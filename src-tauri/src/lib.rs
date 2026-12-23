use ignore::WalkBuilder;
use rayon::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;
use tauri_plugin_opener::OpenerExt;

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResult {
    file_path: String,
    file_name: String,
    line_number: usize,
    snippet: String,
}

#[derive(Serialize)]
pub struct KnowledgeEcho {
    file_path: String,
    file_name: String,
    snippet: String,
    matched_terms: Vec<String>,
    score: f64,
}

#[derive(Serialize)]
pub struct RecentChange {
    file_path: String,
    file_name: String,
    /// Last modification time in milliseconds since the Unix epoch.
    modified_at: u64,
}

#[derive(Clone)]
struct AnalysedDocument {
    path: PathBuf,
    name: String,
    content: String,
    terms: HashMap<String, f64>,
}

#[derive(Clone)]
struct CachedDocument {
    modified: Option<SystemTime>,
    size: u64,
    document: AnalysedDocument,
}

static KNOWLEDGE_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedDocument>>> = OnceLock::new();
/// Pending files passed from the OS before the webview listener is ready: `(frontend_ready, queue)`.
static PENDING_OPEN_FILES: OnceLock<Mutex<(bool, Vec<String>)>> = OnceLock::new();

fn is_markdown_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdx"))
}

fn decode_os_file_arg(raw: &str, cwd: Option<&str>) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("--") {
        return None;
    }
    let path = if trimmed.starts_with("file://") {
        tauri::Url::parse(trimmed)
            .ok()
            .and_then(|url| url.to_file_path().ok())?
    } else {
        let candidate = PathBuf::from(trimmed);
        if candidate.is_absolute() {
            candidate
        } else if let Some(dir) = cwd.filter(|value| !value.trim().is_empty()) {
            PathBuf::from(dir).join(candidate)
        } else {
            candidate
        }
    };
    is_markdown_extension(&path).then(|| path.to_string_lossy().to_string())
}

fn extract_open_file_args(args: &[String], cwd: Option<&str>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter_map(|arg| decode_os_file_arg(arg, cwd))
        .collect()
}

fn focus_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn deliver_open_files<R: tauri::Runtime>(app: &tauri::AppHandle<R>, paths: Vec<String>) {
    use tauri::Emitter;
    if paths.is_empty() {
        return;
    }
    let state = PENDING_OPEN_FILES.get_or_init(|| Mutex::new((false, Vec::new())));
    let ready = if let Ok(mut guard) = state.lock() {
        if guard.0 {
            true
        } else {
            guard.1.extend(paths.clone());
            false
        }
    } else {
        true
    };
    if ready {
        let _ = app.emit("sys-open-file", paths);
    }
    focus_main_window(app);
}

#[tauri::command]
fn drain_pending_open_files() -> Vec<String> {
    let state = PENDING_OPEN_FILES.get_or_init(|| Mutex::new((false, Vec::new())));
    if let Ok(mut guard) = state.lock() {
        guard.0 = true;
        std::mem::take(&mut guard.1)
    } else {
        Vec::new()
    }
}

fn is_cjk(character: char) -> bool {
    matches!(character,
        '\u{3400}'..='\u{4dbf}' |
        '\u{4e00}'..='\u{9fff}' |
        '\u{f900}'..='\u{faff}'
    )
}

fn is_stop_word(word: &str) -> bool {
    matches!(
        word,
        "the"
            | "and"
            | "for"
            | "that"
            | "with"
            | "this"
            | "from"
            | "are"
            | "was"
            | "were"
            | "have"
            | "has"
            | "had"
            | "not"
            | "but"
            | "you"
            | "your"
            | "into"
            | "about"
            | "can"
            | "will"
            | "would"
            | "when"
            | "what"
            | "how"
            | "why"
            | "where"
            | "which"
            | "their"
            | "there"
            | "then"
            | "than"
            | "also"
            | "just"
            | "more"
            | "some"
            | "use"
            | "using"
            | "used"
            | "our"
            | "out"
            | "all"
            | "any"
            | "its"
            | "they"
            | "them"
            | "一个"
            | "我们"
            | "你们"
            | "他们"
            | "可以"
            | "这个"
            | "那个"
            | "什么"
            | "如何"
            | "因为"
            | "所以"
            | "但是"
            | "如果"
            | "以及"
            | "或者"
            | "已经"
            | "没有"
            | "不是"
    )
}

fn tokenize(text: &str) -> Vec<String> {
    let mut terms = Vec::new();
    let mut word = String::new();
    let mut cjk_run = Vec::new();

    let flush_word = |word: &mut String, terms: &mut Vec<String>| {
        if word.chars().count() >= 3 {
            let normalized = word.to_lowercase();
            if !is_stop_word(&normalized) {
                terms.push(normalized);
            }
        }
        word.clear();
    };
    let flush_cjk = |run: &mut Vec<char>, terms: &mut Vec<String>| {
        for pair in run.windows(2) {
            let term: String = pair.iter().collect();
            if !is_stop_word(&term) {
                terms.push(term);
            }
        }
        run.clear();
    };

    for character in text.chars().take(80_000) {
        if is_cjk(character) {
            flush_word(&mut word, &mut terms);
            cjk_run.push(character);
        } else if character.is_alphanumeric() {
            flush_cjk(&mut cjk_run, &mut terms);
            word.push(character);
        } else {
            flush_word(&mut word, &mut terms);
            flush_cjk(&mut cjk_run, &mut terms);
        }
    }
    flush_word(&mut word, &mut terms);
    flush_cjk(&mut cjk_run, &mut terms);
    terms
}

fn document_terms(content: &str, file_name: &str) -> HashMap<String, f64> {
    let mut terms = HashMap::new();
    for term in tokenize(content) {
        *terms.entry(term).or_insert(0.0) += 1.0;
    }
    for term in tokenize(
        file_name
            .trim_end_matches(".markdown")
            .trim_end_matches(".mdx")
            .trim_end_matches(".md"),
    ) {
        *terms.entry(term).or_insert(0.0) += 6.0;
    }
    for heading in content
        .lines()
        .filter(|line| line.trim_start().starts_with('#'))
        .take(30)
    {
        for term in tokenize(heading.trim_start_matches('#')) {
            *terms.entry(term).or_insert(0.0) += 2.5;
        }
    }
    terms
}

fn is_ignored_dir_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "node_modules"
            | "target"
            | "dist"
            | "build"
            | "out"
            | "coverage"
            | "__pycache__"
            | "venv"
            | "vendor"
            | "pods"
            | "deriveddata"
            | "bower_components"
    )
}

fn markdown_files(root: &Path) -> Vec<PathBuf> {
    let root_buf = root.to_path_buf();
    WalkBuilder::new(root)
        .hidden(true)
        .git_ignore(true)
        .filter_entry(move |entry| {
            if entry.path() == root_buf {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                if let Some(name) = entry.file_name().to_str() {
                    if is_ignored_dir_name(name) {
                        return false;
                    }
                }
            }
            true
        })
        .build()
        .filter_map(Result::ok)
        .map(|entry| entry.into_path())
        .filter(|path| {
            path.is_file()
                && matches!(
                    path.extension().and_then(|ext| ext.to_str()),
                    Some("md" | "markdown" | "mdx")
                )
        })
        .collect()
}

fn markdown_files_for_roots(roots: &[String]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    roots
        .iter()
        .map(PathBuf::from)
        .flat_map(|root| {
            if root.is_dir() {
                markdown_files(&root)
            } else if root.is_file()
                && matches!(
                    root.extension().and_then(|ext| ext.to_str()),
                    Some("md" | "markdown" | "mdx")
                )
            {
                vec![root]
            } else {
                Vec::new()
            }
        })
        .filter(|path| seen.insert(path.clone()))
        .collect()
}

fn analyse_markdown_file(path: &Path) -> Option<AnalysedDocument> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok();
    let size = metadata.len();
    let cache = KNOWLEDGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some(cached) = cache.get(path) {
            if cached.modified == modified && cached.size == size {
                return Some(cached.document.clone());
            }
        }
    }

    let mut content = fs::read_to_string(path).ok()?;
    if let Some((byte_index, _)) = content.char_indices().nth(100_000) {
        content.truncate(byte_index);
    }
    let name = path.file_name()?.to_string_lossy().to_string();
    let document = AnalysedDocument {
        path: path.to_path_buf(),
        terms: document_terms(&content, &name),
        name,
        content,
    };
    if let Ok(mut cache) = cache.lock() {
        cache.insert(
            path.to_path_buf(),
            CachedDocument {
                modified,
                size,
                document: document.clone(),
            },
        );
    }
    Some(document)
}

fn plain_text_line(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut text = String::new();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '<'
            && chars
                .get(index + 1)
                .is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, '/' | '!'))
        {
            if let Some(end) = chars[index..].iter().position(|c| *c == '>') {
                index += end + 1;
                continue;
            }
        }
        if chars[index] == '[' {
            if let Some(label_end) = chars[index + 1..].iter().position(|c| *c == ']') {
                let close = index + 1 + label_end;
                if chars.get(close + 1) == Some(&'(') {
                    let mut depth = 1;
                    let mut end = close + 2;
                    while end < chars.len() && depth > 0 {
                        if chars[end] == '(' {
                            depth += 1;
                        }
                        if chars[end] == ')' {
                            depth -= 1;
                        }
                        end += 1;
                    }
                    if depth == 0 {
                        text.extend(&chars[index + 1..close]);
                        index = end;
                        continue;
                    }
                }
            }
        }
        if chars[index] != '`' {
            text.push(chars[index]);
        }
        index += 1;
    }
    text.replace("**", "")
        .replace("__", "")
        .replace("~~", "")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .trim()
        .trim_start_matches(|c: char| matches!(c, '#' | '>' | '*' | '+'))
        .trim()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn contextual_excerpt_terms(text: &str, terms: &[String], limit: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= limit {
        return text.to_string();
    }
    let lowered = text.to_lowercase();
    let offset = terms
        .iter()
        .filter(|term| !term.is_empty())
        .filter_map(|term| lowered.find(term.as_str()))
        .min()
        .map(|byte| {
            let lowered_index = lowered[..byte].chars().count();
            chars
                .iter()
                .enumerate()
                .flat_map(|(index, c)| c.to_lowercase().map(move |_| index))
                .nth(lowered_index)
                .unwrap_or(0)
        })
        .unwrap_or(0);
    let start = offset
        .saturating_sub(limit / 3)
        .min(chars.len().saturating_sub(limit));
    let end = (start + limit).min(chars.len());
    format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        chars[start..end].iter().collect::<String>(),
        if end < chars.len() { "…" } else { "" }
    )
}

fn contextual_excerpt(text: &str, query: &str, limit: usize) -> String {
    let lowered = query.to_lowercase();
    contextual_excerpt_terms(text, std::slice::from_ref(&lowered), limit)
}

fn best_snippet(content: &str, matched_terms: &[String]) -> String {
    let mut best = (0usize, String::new());
    let mut fenced = false;
    for line in content.lines() {
        let raw = line.trim();
        if raw.starts_with("```") || raw.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced
            || raw.starts_with('#')
            || raw.starts_with("![")
            || raw.starts_with('|')
            || raw.contains(['│', '├', '└', '─'])
        {
            continue;
        }
        let cleaned = plain_text_line(raw);
        if cleaned.chars().count() < 24 {
            continue;
        }
        let lowered = cleaned.to_lowercase();
        let hits = matched_terms
            .iter()
            .filter(|term| lowered.contains(term.as_str()))
            .count();
        let score = hits * 4 + 1;
        if score > best.0 {
            best = (score, cleaned);
        }
    }
    let source = if best.1.is_empty() {
        content
            .lines()
            .find(|line| line.trim().chars().count() >= 12)
            .unwrap_or("")
            .trim()
            .to_string()
    } else {
        best.1
    };
    let plain = plain_text_line(&source);
    let term = matched_terms
        .iter()
        .find(|term| plain.to_lowercase().contains(term.as_str()))
        .map(String::as_str)
        .unwrap_or("");
    contextual_excerpt(&plain, term, 180)
}

fn rank_knowledge_echoes(
    documents: &[AnalysedDocument],
    current: &Path,
    limit: usize,
) -> Vec<KnowledgeEcho> {
    let current_document = match documents.iter().find(|document| document.path == current) {
        Some(document) => document,
        None => return Vec::new(),
    };

    let mut document_frequency: HashMap<&str, usize> = HashMap::new();
    for document in documents {
        let unique: HashSet<&str> = document.terms.keys().map(String::as_str).collect();
        for term in unique {
            *document_frequency.entry(term).or_insert(0) += 1;
        }
    }
    let document_count = documents.len() as f64;
    let idf = |term: &str| {
        ((document_count + 1.0) / (*document_frequency.get(term).unwrap_or(&0) as f64 + 1.0)).ln()
            + 1.0
    };
    let weighted = |frequency: f64, term: &str| (1.0 + frequency.ln()) * idf(term);
    let current_norm = current_document
        .terms
        .iter()
        .map(|(term, frequency)| weighted(*frequency, term).powi(2))
        .sum::<f64>()
        .sqrt();

    let mut echoes: Vec<KnowledgeEcho> = documents
        .iter()
        .filter(|document| document.path != current)
        .filter_map(|document| {
            let candidate_norm = document
                .terms
                .iter()
                .map(|(term, frequency)| weighted(*frequency, term).powi(2))
                .sum::<f64>()
                .sqrt();
            if current_norm == 0.0 || candidate_norm == 0.0 {
                return None;
            }

            let mut contributions: Vec<(&String, f64)> = current_document
                .terms
                .iter()
                .filter_map(|(term, current_frequency)| {
                    let candidate_frequency = document.terms.get(term)?;
                    Some((
                        term,
                        weighted(*current_frequency, term) * weighted(*candidate_frequency, term),
                    ))
                })
                .collect();
            contributions.sort_by(|a, b| b.1.total_cmp(&a.1));
            let score = contributions
                .iter()
                .map(|(_, contribution)| contribution)
                .sum::<f64>()
                / (current_norm * candidate_norm);
            if score < 0.025 || contributions.is_empty() {
                return None;
            }
            let matched_terms: Vec<String> = contributions
                .into_iter()
                .take(4)
                .map(|(term, _)| term.clone())
                .collect();
            Some(KnowledgeEcho {
                file_path: document.path.to_string_lossy().to_string(),
                file_name: document.name.clone(),
                snippet: best_snippet(&document.content, &matched_terms),
                matched_terms,
                score,
            })
        })
        .collect();

    echoes.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.file_name.cmp(&b.file_name))
    });
    echoes.truncate(limit.clamp(1, 8));
    echoes
}

#[tauri::command]
async fn find_knowledge_echoes(
    root_paths: Vec<String>,
    current_file: String,
    limit: usize,
) -> Result<Vec<KnowledgeEcho>, String> {
    let current = PathBuf::from(&current_file);
    if root_paths.is_empty() || !current.is_file() {
        return Ok(Vec::new());
    }

    let files = markdown_files_for_roots(&root_paths);
    if files.len() < 2 {
        return Ok(Vec::new());
    }

    let documents: Vec<AnalysedDocument> = files
        .par_iter()
        .filter_map(|path| analyse_markdown_file(path))
        .collect();

    Ok(rank_knowledge_echoes(&documents, &current, limit))
}

fn unix_millis(time: SystemTime) -> Option<u64> {
    time.duration_since(SystemTime::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as u64)
}

/// Newest first; files changed before `since_ms` are left out.
fn recent_changes_for_files(files: &[PathBuf], since_ms: u64, limit: usize) -> Vec<RecentChange> {
    let mut changes: Vec<RecentChange> = files
        .par_iter()
        .filter_map(|path| {
            let modified_at = unix_millis(fs::metadata(path).ok()?.modified().ok()?)?;
            if modified_at < since_ms {
                return None;
            }
            Some(RecentChange {
                file_path: path.to_string_lossy().to_string(),
                file_name: path.file_name()?.to_string_lossy().to_string(),
                modified_at,
            })
        })
        .collect();
    changes.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.file_path.cmp(&b.file_path))
    });
    changes.truncate(limit.clamp(1, 50));
    changes
}

#[tauri::command]
async fn recent_markdown_changes(
    root_paths: Vec<String>,
    since_ms: u64,
    limit: usize,
) -> Result<Vec<RecentChange>, String> {
    // Walking the folders is blocking I/O; keep it off the async runtime.
    tauri::async_runtime::spawn_blocking(move || {
        let files = markdown_files_for_roots(&root_paths);
        recent_changes_for_files(&files, since_ms, limit)
    })
    .await
    .map_err(|error| error.to_string())
}

fn tokenize_search_query(query: &str) -> Vec<String> {
    let mut terms = Vec::new();
    for raw in query.split_whitespace() {
        let term = raw.to_lowercase();
        if !term.is_empty() && !terms.contains(&term) {
            terms.push(term);
        }
    }
    terms
}

#[derive(Debug, Clone)]
struct RankedSearchHit {
    tier: u8,
    hit_terms: usize,
    result: SearchResult,
}

fn search_document_content(
    file_path: &Path,
    content: &str,
    terms: &[String],
) -> Vec<RankedSearchHit> {
    if terms.is_empty() {
        return Vec::new();
    }
    let Some(file_name_os) = file_path.file_name() else {
        return Vec::new();
    };
    let file_name = file_name_os.to_string_lossy().to_string();
    let file_name_lower = file_name.to_lowercase();
    let file_stem_lower = file_path
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    let name_hits: Vec<bool> = terms
        .iter()
        .map(|term| file_name_lower.contains(term.as_str()))
        .collect();
    let name_hit_count = name_hits.iter().filter(|matched| **matched).count();

    let mut doc_covered = name_hits.clone();
    let mut candidate_lines: Vec<(usize, String, Vec<bool>, usize)> = Vec::new();

    for (i, line) in content.lines().enumerate() {
        let plain = plain_text_line(line);
        if plain.is_empty() {
            continue;
        }
        // The group already names the document; prefer its actual content over a duplicate H1.
        if i == 0 && line.trim_start().starts_with("# ") && file_stem_lower == plain.to_lowercase()
        {
            continue;
        }
        let plain_lower = plain.to_lowercase();
        let line_hits: Vec<bool> = terms
            .iter()
            .map(|term| plain_lower.contains(term.as_str()))
            .collect();
        let line_hit_count = line_hits.iter().filter(|matched| **matched).count();
        if line_hit_count > 0 {
            for (idx, matched) in line_hits.iter().enumerate() {
                if *matched {
                    doc_covered[idx] = true;
                }
            }
            candidate_lines.push((i + 1, plain, line_hits, line_hit_count));
        }
    }

    // Document-level AND: every query term must appear in filename or body.
    if !doc_covered.iter().all(|matched| *matched) {
        return Vec::new();
    }

    let name_all = name_hit_count == terms.len();
    let joined_terms = terms.join(" ");
    let joined_dash = terms.join("-");
    let joined_under = terms.join("_");
    let name_exact_or_prefix = file_stem_lower == joined_terms
        || file_stem_lower == joined_dash
        || file_stem_lower == joined_under
        || file_stem_lower.starts_with(&terms[0]);

    let file_path_str = file_path.to_string_lossy().to_string();
    let mut hits = Vec::new();

    if candidate_lines.is_empty() {
        let tier = if name_all && name_exact_or_prefix {
            0
        } else if name_all {
            1
        } else {
            2
        };
        hits.push(RankedSearchHit {
            tier,
            hit_terms: name_hit_count,
            result: SearchResult {
                file_path: file_path_str,
                file_name,
                line_number: 1,
                snippet: best_snippet(content, terms),
            },
        });
        return hits;
    }

    candidate_lines.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.0.cmp(&b.0)));

    // Pick up to 3 representative lines, preferring lines hitting the most terms and ensuring
    // cross-line AND matches surface at least one line covering uncovered terms.
    let mut selected_indices: Vec<usize> = Vec::with_capacity(3);
    let mut covered_so_far = name_hits;

    for (idx, (_, _, _, _)) in candidate_lines.iter().enumerate() {
        if selected_indices.len() >= 3 {
            break;
        }
        selected_indices.push(idx);
        for (t_idx, matched) in candidate_lines[idx].2.iter().enumerate() {
            if *matched {
                covered_so_far[t_idx] = true;
            }
        }
        if selected_indices.len() == 2 && covered_so_far.iter().any(|m| !*m) {
            if let Some(cover_idx) = candidate_lines
                .iter()
                .enumerate()
                .skip(idx + 1)
                .find(|(_, item)| {
                    item.2
                        .iter()
                        .enumerate()
                        .any(|(t_idx, m)| *m && !covered_so_far[t_idx])
                })
                .map(|(found_idx, _)| found_idx)
            {
                selected_indices.push(cover_idx);
                break;
            }
        }
    }

    for idx in selected_indices {
        let (line_number, plain, _, line_hit_count) = &candidate_lines[idx];
        let tier = if name_all && name_exact_or_prefix {
            0
        } else if name_all {
            1
        } else if name_hit_count > 0 {
            2
        } else if *line_hit_count == terms.len() {
            3
        } else {
            4
        };
        hits.push(RankedSearchHit {
            tier,
            hit_terms: (*line_hit_count).max(name_hit_count),
            result: SearchResult {
                file_path: file_path_str.clone(),
                file_name: file_name.clone(),
                line_number: *line_number,
                snippet: contextual_excerpt_terms(plain, terms, 160),
            },
        });
    }

    hits
}

fn rank_search_hits(mut hits: Vec<RankedSearchHit>, limit: usize) -> Vec<SearchResult> {
    hits.sort_by(|a, b| {
        a.tier
            .cmp(&b.tier)
            .then_with(|| b.hit_terms.cmp(&a.hit_terms))
            .then_with(|| a.result.file_path.cmp(&b.result.file_path))
            .then_with(|| a.result.line_number.cmp(&b.result.line_number))
    });
    hits.truncate(limit);
    hits.into_iter().map(|hit| hit.result).collect()
}

#[tauri::command]
async fn search_content(
    root_paths: Vec<String>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    let terms = tokenize_search_query(&query);
    if terms.is_empty() {
        return Ok(vec![]);
    }

    // 1. Collect files from every linked knowledge source, without copying them.
    let md_files = markdown_files_for_roots(&root_paths);

    // 2. Process files in parallel with rayon
    let hits: Vec<RankedSearchHit> = md_files
        .par_iter()
        .filter_map(|file_path| {
            let content = fs::read_to_string(file_path).ok()?;
            Some(search_document_content(file_path, &content, &terms))
        })
        .flatten()
        .collect();

    Ok(rank_search_hits(hits, 100))
}

/// Page margins for Export PDF / Print, in millimetres. They must match the `@page` margin in
/// src/style/index.less: on macOS WebKit counts pages with these values but lays them out with
/// the CSS ones, so any difference drops the end of the note from the PDF.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const PRINT_MARGIN_TOP_BOTTOM_MM: f64 = 16.0;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const PRINT_MARGIN_LEFT_RIGHT_MM: f64 = 15.0;

/// Validate that an external handoff target exists, is a regular file, and is a Markdown document.
fn validate_markdown_file_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty file path".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_file() {
        return Err("File does not exist".to_string());
    }
    let is_markdown = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdx"));
    if !is_markdown {
        return Err("Only Markdown files can be opened externally".to_string());
    }
    Ok(path)
}

fn normalize_editor_arg(editor: Option<String>) -> Option<String> {
    editor
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_editor_app_alias(editor: &str) -> Option<&'static str> {
    match editor.trim().to_ascii_lowercase().as_str() {
        "code" => Some("Visual Studio Code"),
        "code-insiders" => Some("Visual Studio Code - Insiders"),
        "cursor" => Some("Cursor"),
        "zed" => Some("Zed"),
        "subl" | "sublime" => Some("Sublime Text"),
        "typora" => Some("Typora"),
        "obsidian" => Some("Obsidian"),
        "nova" => Some("Nova"),
        "bbedit" => Some("BBEdit"),
        "antigravity" | "agy" => Some("Antigravity"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn resolve_macos_cli(editor: &str) -> Option<PathBuf> {
    let candidate = Path::new(editor);
    if editor.contains('/') {
        return (candidate.is_file() && !editor.ends_with(".app")).then(|| candidate.to_path_buf());
    }
    let mut search_dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).collect())
        .unwrap_or_default();
    search_dirs.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/Applications/Visual Studio Code.app/Contents/Resources/app/bin"),
        PathBuf::from("/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin"),
        PathBuf::from("/Applications/Cursor.app/Contents/Resources/app/bin"),
        PathBuf::from("/Applications/Sublime Text.app/Contents/SharedSupport/bin"),
    ]);
    if let Ok(home) = std::env::var("HOME") {
        search_dirs.push(PathBuf::from(home).join(".local/bin"));
    }
    search_dirs
        .into_iter()
        .map(|dir| dir.join(editor))
        .find(|path| path.is_file())
}

fn launch_with_custom_editor(target: &Path, editor: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if let Some(binary) = resolve_macos_cli(editor) {
            std::process::Command::new(binary)
                .arg(target)
                .spawn()
                .map(|_| ())
                .map_err(|error| error.to_string())?;
            return Ok(());
        }
        let app_name = macos_editor_app_alias(editor).unwrap_or(editor);
        let output = std::process::Command::new("open")
            .arg("-a")
            .arg(app_name)
            .arg(target)
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Unable to open with '{editor}'")
        } else {
            stderr
        });
    }

    #[cfg(target_os = "windows")]
    {
        if std::process::Command::new(editor).arg(target).spawn().is_ok() {
            return Ok(());
        }
        // Fallback for `.cmd`/`.bat` shims like `code.cmd` or `cursor.cmd` on PATH.
        let status = std::process::Command::new("cmd")
            .args(["/C", "where", editor])
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false);
        if status {
            std::process::Command::new("cmd")
                .arg("/C")
                .arg(editor)
                .arg(target)
                .spawn()
                .map(|_| ())
                .map_err(|error| error.to_string())?;
            return Ok(());
        }
        return Err(format!("Unable to find editor '{editor}'"));
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new(editor)
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn open_file_externally(
    app: tauri::AppHandle,
    path: String,
    editor: Option<String>,
) -> Result<(), String> {
    let target = validate_markdown_file_path(&path)?;
    match normalize_editor_arg(editor) {
        None => app
            .opener()
            .open_path(target.to_string_lossy().as_ref(), None::<&str>)
            .map_err(|error| error.to_string()),
        Some(ed) => launch_with_custom_editor(&target, &ed),
    }
}

#[tauri::command]
fn reveal_file_in_manager(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let target = validate_markdown_file_path(&path)?;
    app.opener()
        .reveal_item_in_dir(target)
        .map_err(|error| error.to_string())
}

/// Open the system print dialog for the note being read ("Save as PDF" lives there).
#[tauri::command]
fn print_document(webview: tauri::Webview) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Tauri's own print passes zero margins to WebKit (see the constants above).
        webview
            .with_webview(|platform| unsafe { macos_print::run(platform.inner()) })
            .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        webview.print().map_err(|error| error.to_string())
    }
}

#[cfg(target_os = "macos")]
mod macos_print {
    use super::{PRINT_MARGIN_LEFT_RIGHT_MM, PRINT_MARGIN_TOP_BOTTOM_MM};
    use objc2_app_kit::NSPrintInfo;
    use objc2_web_kit::WKWebView;

    const POINTS_PER_MM: f64 = 72.0 / 25.4;

    /// Safety: `webview` must be the WKWebView pointer Tauri hands to `with_webview`,
    /// and this must run on the main thread (which `with_webview` guarantees).
    pub unsafe fn run(webview: *mut std::ffi::c_void) {
        let webview = &*(webview as *const WKWebView);
        let print_info = NSPrintInfo::sharedPrintInfo();
        let top_bottom = PRINT_MARGIN_TOP_BOTTOM_MM * POINTS_PER_MM;
        let left_right = PRINT_MARGIN_LEFT_RIGHT_MM * POINTS_PER_MM;
        print_info.setTopMargin(top_bottom);
        print_info.setBottomMargin(top_bottom);
        print_info.setLeftMargin(left_right);
        print_info.setRightMargin(left_right);

        let operation = webview.printOperationWithPrintInfo(&print_info);
        // Let the print sheet run without blocking the reader.
        operation.setCanSpawnSeparateThread(true);
        match webview.window() {
            Some(window) => operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                &window,
                None,
                None,
                std::ptr::null_mut(),
            ),
            None => {
                operation.runOperation();
            }
        }
    }
}

/// The macOS menu bar. Tauri's default menu binds ⌘W to "Close Window"; the menu sees key
/// equivalents before the page does, so ⌘W would close the whole window instead of a tab.
/// This keeps the default menu's items and gives ⌘T/⌘W to tabs.
#[cfg(target_os = "macos")]
fn macos_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID};

    let package = app.package_info();
    let about = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        ..Default::default()
    };
    let app_menu = Submenu::with_items(
        app,
        package.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &MenuItem::with_id(app, MENU_NEW_TAB, "New Tab", true, Some("CmdOrCtrl+T"))?,
            &MenuItem::with_id(app, MENU_REOPEN_TAB, "Reopen Closed Tab", true, Some("CmdOrCtrl+Shift+T"))?,
            &MenuItem::with_id(app, MENU_CLOSE_TAB, "Close Tab", true, Some("CmdOrCtrl+W"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, MENU_CLOSE_WINDOW, "Close Window", true, Some("CmdOrCtrl+Shift+W"))?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view_menu = Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?;
    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MENU_NEW_TAB: &str = "new-tab";
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MENU_REOPEN_TAB: &str = "reopen-tab";
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MENU_CLOSE_TAB: &str = "close-tab";
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MENU_CLOSE_WINDOW: &str = "close-window";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        let paths = extract_open_file_args(&args, Some(&cwd));
        deliver_open_files(app, paths);
        focus_main_window(app);
    }));
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        use tauri::{Emitter, Manager};
        match event.id().as_ref() {
            MENU_NEW_TAB => {
                let _ = app.emit("menu://new-tab", ());
            }
            MENU_REOPEN_TAB => {
                let _ = app.emit("menu://reopen-tab", ());
            }
            MENU_CLOSE_TAB => {
                let _ = app.emit("menu://close-tab", ());
            }
            MENU_CLOSE_WINDOW => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
            _ => {}
        }
    });
    builder
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            let cwd = std::env::current_dir()
                .ok()
                .map(|dir| dir.to_string_lossy().to_string());
            let paths = extract_open_file_args(&args, cwd.as_deref());
            if !paths.is_empty() {
                deliver_open_files(app.handle(), paths);
            }
            Ok(())
        })
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            search_content,
            find_knowledge_echoes,
            recent_markdown_changes,
            open_file_externally,
            reveal_file_in_manager,
            drain_pending_open_files,
            print_document
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // `RunEvent::Opened` is only exposed by Tauri on macOS. Other
            // desktop platforms receive file paths through launch arguments
            // and `tauri-plugin-single-instance`.
            #[cfg(target_os = "macos")]
            {
                if let tauri::RunEvent::Opened { urls } = event {
                    let paths: Vec<String> = urls
                        .iter()
                        .filter_map(|url| url.to_file_path().ok())
                        .filter(|path| is_markdown_extension(path))
                        .map(|path| path.to_string_lossy().to_string())
                        .collect();
                    deliver_open_files(app_handle, paths);
                }
            }

            #[cfg(not(target_os = "macos"))]
            let _ = (app_handle, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpts_remove_markup_without_rendering_html() {
        assert_eq!(plain_text_line("# <strong>Memory</strong> and [knowledge](https://example.com/a(b)) **return** with `context`"), "Memory and knowledge return with context");
        assert_eq!(
            plain_text_line("中文 <em>知识</em> &amp; memory_value"),
            "中文 知识 & memory_value"
        );
    }

    #[test]
    fn excerpts_keep_late_unicode_matches_in_view() {
        let line = format!(
            "{}知识回响{}",
            "很长的前言".repeat(50),
            "后面的解释".repeat(50)
        );
        let excerpt = contextual_excerpt(&line, "知识回响", 160);
        assert!(excerpt.contains("知识回响"));
        assert!(excerpt.starts_with('…'));
        assert!(excerpt.ends_with('…'));
        assert!(excerpt.chars().count() <= 162);
        assert!(
            contextual_excerpt(&format!("{}İDEA context", "前言".repeat(80)), "İDEA", 80)
                .contains("İDEA")
        );
    }

    #[test]
    fn echoes_prefer_readable_prose_over_code_and_directory_trees() {
        let content = "# Memory\n```python\nmemory = memory_store(memory)\n```\n│ ├── memory.py memory memory\nA saved memory becomes useful when it returns alongside a related question.";
        let excerpt = best_snippet(content, &["memory".to_string()]);
        assert!(excerpt.starts_with("A saved memory"));
        assert!(!excerpt.contains("memory.py"));
    }

    #[test]
    fn recent_changes_are_newest_first_and_skip_old_files() {
        let root = std::env::temp_dir().join(format!(
            "pyrus-recent-changes-{}-{}",
            std::process::id(),
            unix_millis(SystemTime::now()).unwrap()
        ));
        fs::create_dir_all(root.join("nested")).unwrap();
        let base = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000);
        let write = |name: &str, seconds: u64| {
            let path = root.join(name);
            fs::write(&path, "# note").unwrap();
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(base + std::time::Duration::from_secs(seconds))
                .unwrap();
        };
        write("old.md", 0);
        write("middle.md", 100);
        write("nested/newest.md", 200);
        write("ignored.txt", 300);

        let since = unix_millis(base + std::time::Duration::from_secs(50)).unwrap();
        let files = markdown_files_for_roots(&[root.to_string_lossy().to_string()]);
        let changes = recent_changes_for_files(&files, since, 8);
        let names: Vec<&str> = changes.iter().map(|change| change.file_name.as_str()).collect();
        assert_eq!(names, vec!["newest.md", "middle.md"]);
        assert_eq!(recent_changes_for_files(&files, since, 1).len(), 1);

        fs::remove_dir_all(root).unwrap();
    }

    fn analysed(path: &str, content: &str) -> AnalysedDocument {
        let path = PathBuf::from(path);
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        AnalysedDocument {
            terms: document_terms(content, &name),
            content: content.to_string(),
            path,
            name,
        }
    }

    #[test]
    fn tokenizes_english_and_chinese_ideas() {
        let terms = tokenize("A forgotten article returns. 被遗忘的知识重新出现。");
        assert!(terms.contains(&"forgotten".to_string()));
        assert!(terms.contains(&"article".to_string()));
        assert!(terms.contains(&"遗忘".to_string()));
        assert!(terms.contains(&"知识".to_string()));
    }

    #[test]
    fn ranks_related_note_before_unrelated_note() {
        let current = analysed(
            "/demo/current.md",
            "# Forgotten knowledge\nSaving an article is a promise to a future self. The product should return a saved idea when it becomes useful."
        );
        let related = analysed(
            "/demo/related.md",
            "# Why saved articles disappear\nA forgotten saved article becomes useful when it returns beside a related question for your future self."
        );
        let unrelated = analysed(
            "/demo/unrelated.md",
            "# Hiking checklist\nBring water, a rain jacket, trail snacks, a compass, and an offline map for the mountain."
        );
        let documents = vec![current, unrelated, related];

        let echoes = rank_knowledge_echoes(&documents, Path::new("/demo/current.md"), 5);

        assert_eq!(echoes.len(), 1);
        assert_eq!(echoes[0].file_name, "related.md");
        assert!(echoes[0].snippet.contains("forgotten saved article"));
        assert!(echoes[0]
            .matched_terms
            .iter()
            .any(|term| term == "saved" || term == "article"));
    }

    #[test]
    fn limits_echoes_and_excludes_current_document() {
        let documents = vec![
            analysed(
                "/demo/current.md",
                "# Product idea\nA saved product idea can return at the useful moment.",
            ),
            analysed(
                "/demo/one.md",
                "# Saved idea\nA useful product idea returns at the right moment.",
            ),
            analysed(
                "/demo/two.md",
                "# Product moment\nReturn a saved product idea when it is useful.",
            ),
        ];

        let echoes = rank_knowledge_echoes(&documents, Path::new("/demo/current.md"), 1);

        assert_eq!(echoes.len(), 1);
        assert_ne!(echoes[0].file_name, "current.md");
    }

    #[test]
    fn external_handoff_validates_existing_markdown_files_only() {
        let root = std::env::temp_dir().join(format!(
            "pyrus-external-handoff-{}-{}",
            std::process::id(),
            unix_millis(SystemTime::now()).unwrap()
        ));
        fs::create_dir_all(&root).unwrap();
        let md_path = root.join("Note.MD");
        let mdx_path = root.join("doc.mdx");
        let script_path = root.join("run.sh");
        fs::write(&md_path, "# hi").unwrap();
        fs::write(&mdx_path, "# hi").unwrap();
        fs::write(&script_path, "echo hi").unwrap();

        assert!(validate_markdown_file_path(md_path.to_str().unwrap()).is_ok());
        assert!(validate_markdown_file_path(mdx_path.to_str().unwrap()).is_ok());
        assert!(validate_markdown_file_path(script_path.to_str().unwrap()).is_err());
        assert!(validate_markdown_file_path(root.to_str().unwrap()).is_err());
        assert!(validate_markdown_file_path(root.join("missing.md").to_str().unwrap()).is_err());
        assert!(validate_markdown_file_path("   ").is_err());

        assert_eq!(normalize_editor_arg(None), None);
        assert_eq!(normalize_editor_arg(Some("   ".to_string())), None);
        assert_eq!(
            normalize_editor_arg(Some("  code  ".to_string())),
            Some("code".to_string())
        );
        assert_eq!(macos_editor_app_alias("code"), Some("Visual Studio Code"));
        assert_eq!(macos_editor_app_alias("CURSOR"), Some("Cursor"));
        assert_eq!(macos_editor_app_alias("Typora"), Some("Typora"));
        assert_eq!(macos_editor_app_alias("nonexistent-editor"), None);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn extract_open_file_args_decodes_urls_resolves_relative_and_filters_flags() {
        let args = vec![
            "/Applications/Pyrus.app/Contents/MacOS/Pyrus".to_string(),
            "--devtools".to_string(),
            "notes/hello.md".to_string(),
            "file:///tmp/my%20note%20%E4%B8%AD%E6%96%87.markdown".to_string(),
            "/tmp/ignore.txt".to_string(),
            "/tmp/guide.MDX".to_string(),
        ];
        let extracted = extract_open_file_args(&args, Some("/workspace"));
        assert_eq!(
            extracted,
            vec![
                "/workspace/notes/hello.md".to_string(),
                "/tmp/my note 中文.markdown".to_string(),
                "/tmp/guide.MDX".to_string(),
            ]
        );
    }

    #[test]
    fn multi_term_search_enforces_document_and_and_ranks_filenames_first() {
        let terms = tokenize_search_query("  Rust   Mermaid  rust ");
        assert_eq!(terms, vec!["rust".to_string(), "mermaid".to_string()]);

        let arch_hits = search_document_content(
            Path::new("/kb/architecture-overview.md"),
            "# Overview\nBuilt with Rust and Tauri.\nRenders Mermaid diagrams natively.",
            &terms,
        );
        let partial_hits = search_document_content(
            Path::new("/kb/notes.md"),
            "# Notes\nOnly talks about Rust here.",
            &terms,
        );
        let single_line_hits = search_document_content(
            Path::new("/kb/diagram-guide.md"),
            "# Guide\nRust renders Mermaid on the fly.",
            &terms,
        );
        let filename_hits = search_document_content(
            Path::new("/kb/rust-mermaid.md"),
            "# Design\nA concise reference for rendering pipelines.",
            &terms,
        );

        assert!(partial_hits.is_empty());
        assert_eq!(arch_hits.len(), 2);

        let mut all = Vec::new();
        all.extend(arch_hits);
        all.extend(single_line_hits);
        all.extend(filename_hits);
        let ranked = rank_search_hits(all, 20);
        let ordered_names: Vec<&str> = ranked.iter().map(|r| r.file_name.as_str()).collect();
        // Filename full match -> single-line full match -> cross-line AND match
        assert_eq!(ordered_names[0], "rust-mermaid.md");
        assert_eq!(ordered_names[1], "diagram-guide.md");
        assert_eq!(ordered_names[2], "architecture-overview.md");
    }

    #[test]
    fn filename_priority_beats_body_match_for_release_checklist_and_handles_cjk_and_symbols() {
        let terms = tokenize_search_query("release checklist");
        let a = search_document_content(
            Path::new("/kb/release-checklist.md"),
            "# Steps\nVerify PDF export and installers.",
            &terms,
        );
        let b = search_document_content(
            Path::new("/kb/notes.md"),
            "# Notes\nFollow the release checklist before tagging.",
            &terms,
        );
        let ranked = rank_search_hits([b, a].concat(), 10);
        assert_eq!(ranked[0].file_name, "release-checklist.md");
        assert_eq!(ranked[1].file_name, "notes.md");

        let cjk_terms = tokenize_search_query("本地 阅读");
        let cjk = search_document_content(
            Path::new("/kb/本地阅读指南.md"),
            "# 指南\n零搬家本地阅读体验。",
            &cjk_terms,
        );
        assert_eq!(cjk.len(), 1);

        let special_terms = tokenize_search_query("C++ [v0.11]");
        let special = search_document_content(
            Path::new("/kb/changelog.md"),
            "# Log\nAdded C++ highlighter notes in [v0.11] release.",
            &special_terms,
        );
        assert_eq!(special.len(), 1);
    }
}
