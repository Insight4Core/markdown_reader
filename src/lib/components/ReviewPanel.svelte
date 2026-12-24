<script lang="ts">
  import { tick } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import { t } from '$lib/i18n.svelte';
  import type { ReviewAnnotation } from '$lib/review-annotations';

  interface Props {
    annotations: ReviewAnnotation[];
    compact: boolean;
    activeAnnotationId: string | null;
    isMac: boolean;
    reducedMotion: boolean;
    onSelect: (annotation: ReviewAnnotation) => void;
    onUpdate: (id: string, comment: string) => void;
    onDelete: (id: string) => void;
    onClearAll: () => void;
    onCopyPrompt: () => void;
    onClose: () => void;
    onEditingChange?: (editing: boolean) => void;
  }

  let {
    annotations,
    compact,
    activeAnnotationId,
    isMac,
    reducedMotion,
    onSelect,
    onUpdate,
    onDelete,
    onClearAll,
    onCopyPrompt,
    onClose,
    onEditingChange,
  }: Props = $props();

  let editingId = $state<string | null>(null);
  let editingDraft = $state('');
  let editTextareaEl = $state<HTMLTextAreaElement | undefined>(undefined);

  let orderedAnnotations = $derived.by(() => {
    const active = annotations
      .filter(a => !a.stale)
      .sort((a, b) => (a.lineStart - b.lineStart) || (a.lineEnd - b.lineEnd) || (a.createdAt - b.createdAt));
    const stale = annotations
      .filter(a => a.stale)
      .sort((a, b) => a.createdAt - b.createdAt);
    return [...active, ...stale];
  });

  $effect(() => {
    onEditingChange?.(editingId !== null);
  });

  $effect(() => {
    if (editingId && !annotations.some(a => a.id === editingId)) {
      editingId = null;
      editingDraft = '';
    }
  });

  $effect(() => {
    if (!activeAnnotationId) return;
    const id = activeAnnotationId;
    void tick().then(() => {
      document.getElementById(`review-card-${id}`)?.scrollIntoView({
        behavior: reducedMotion ? 'instant' : 'smooth',
        block: 'nearest',
      });
    });
  });

  export function cancelEditing() {
    editingId = null;
    editingDraft = '';
  }

  function startEdit(annotation: ReviewAnnotation, event: MouseEvent) {
    event.stopPropagation();
    editingId = annotation.id;
    editingDraft = annotation.comment;
    void tick().then(() => editTextareaEl?.focus());
  }

  function saveEdit(id: string) {
    const trimmed = editingDraft.trim();
    if (!trimmed) return;
    onUpdate(id, trimmed);
    editingId = null;
    editingDraft = '';
  }

  function handleEditKeydown(event: KeyboardEvent, id: string) {
    if (event.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      saveEdit(id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEditing();
    }
  }

  function lineLabel(a: ReviewAnnotation) {
    return a.lineStart === a.lineEnd ? `L${a.lineStart}` : `L${a.lineStart}\u2013L${a.lineEnd}`;
  }
</script>

{#snippet panelBody()}
  <header class="review-panel__head">
    <div class="review-panel__title">
      <strong>{t('review.panel_title')}</strong>
      <span>({annotations.length})</span>
    </div>
    <div class="review-panel__head-actions">
      {#if annotations.length > 0}
        <button type="button" class="review-panel__link review-panel__link--danger" onclick={onClearAll}>{t('review.clear_all')}</button>
      {/if}
      <button type="button" class="review-panel__link" onclick={onClose}>{t('review.close')}</button>
    </div>
  </header>

  <div class="review-panel__list">
    {#each orderedAnnotations as item (item.id)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <article
        id={`review-card-${item.id}`}
        class="review-card"
        class:review-card--active={activeAnnotationId === item.id}
        class:review-card--stale={Boolean(item.stale)}
        onclick={() => { if (editingId !== item.id) onSelect(item); }}
      >
        <div class="review-card__meta">
          {#if item.stale}
            <span class="review-card__stale">{t('review.stale_badge')}</span>
          {:else}
            <span class="review-card__line">{lineLabel(item)}</span>
          {/if}
          <div class="review-card__ops">
            {#if editingId !== item.id}
              <button type="button" onclick={(e) => startEdit(item, e)}>{t('review.edit')}</button>
            {/if}
            <button
              type="button"
              class="review-card__del"
              onclick={(e) => { e.stopPropagation(); onDelete(item.id); }}
            >{t('review.delete')}</button>
          </div>
        </div>

        <blockquote class="review-card__quote">{item.quote}{item.quoteTruncated ? '\u2026' : ''}</blockquote>

        {#if editingId === item.id}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="review-card__editor" onclick={(e) => e.stopPropagation()}>
            <textarea
              bind:this={editTextareaEl}
              bind:value={editingDraft}
              rows="3"
              onkeydown={(e) => handleEditKeydown(e, item.id)}
            ></textarea>
            <div class="review-card__editor-actions">
              <button type="button" onclick={cancelEditing}>{t('review.cancel')}</button>
              <button type="button" class="review-card__editor-save" disabled={!editingDraft.trim()} onclick={() => saveEdit(item.id)}>{t('review.save')}</button>
            </div>
          </div>
        {:else}
          <p class="review-card__comment">{item.comment}</p>
        {/if}
      </article>
    {/each}
  </div>

  <footer class="review-panel__foot">
    <button type="button" class="review-panel__copy" disabled={annotations.length === 0} onclick={onCopyPrompt}>
      <span>{t('review.copy_btn')} ({annotations.length})</span>
      <kbd>{isMac ? '⌥⌘C' : 'Ctrl+Alt+C'}</kbd>
    </button>
    <p class="review-panel__privacy">{t('review.footer_privacy')}</p>
  </footer>
{/snippet}

{#if compact}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="review-drawer-overlay"
    onclick={onClose}
    transition:fade={{ duration: reducedMotion ? 0 : 140 }}
  ></div>
  <aside
    class="review-panel review-panel--compact"
    aria-label={t('review.panel_title')}
    transition:fly={{ x: 24, duration: reducedMotion ? 0 : 180 }}
  >
    {@render panelBody()}
  </aside>
{:else}
  <aside
    class="review-panel review-panel--desktop"
    aria-label={t('review.panel_title')}
  >
    {@render panelBody()}
  </aside>
{/if}

<style>
  .review-drawer-overlay {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: color-mix(in srgb, var(--color-text-primary) 16%, transparent);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
  }

  .review-panel {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid color-mix(in srgb, var(--color-primary) 26%, var(--color-border));
    border-radius: 18px;
    color: var(--color-text-primary);
    background: color-mix(in srgb, var(--color-side-bg) 94%, var(--color-bg));
    box-shadow: 0 20px 48px color-mix(in srgb, var(--color-text-primary) 13%, transparent);
    backdrop-filter: blur(22px) saturate(130%);
    -webkit-backdrop-filter: blur(22px) saturate(130%);
  }

  .review-panel--desktop {
    position: sticky;
    top: 76px;
    z-index: 4;
    width: 278px;
    max-height: calc(100vh - 100px);
    margin: 24px 0 70px;
  }

  .review-panel--compact {
    position: fixed;
    top: 12px;
    right: 12px;
    bottom: 12px;
    z-index: 90;
    width: min(350px, calc(100vw - 24px));
  }

  .review-panel__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 13px 14px;
    border-bottom: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
    flex: none;
  }

  .review-panel__title {
    display: flex;
    align-items: baseline;
    gap: 5px;
    font-size: 13px;
  }

  .review-panel__title strong {
    font-weight: 700;
  }

  .review-panel__title span {
    color: var(--color-text-gray);
    font: 600 11px var(--font-family-code);
  }

  .review-panel__head-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .review-panel__link {
    padding: 3px 6px;
    border: 0;
    border-radius: 6px;
    color: var(--color-text-gray);
    background: transparent;
    font: 500 12px var(--font-family-body);
    cursor: pointer;
  }

  .review-panel__link:hover {
    color: var(--color-text-primary);
    background: var(--color-primary-alpha-10);
  }

  .review-panel__link--danger:hover {
    color: var(--color-danger);
    background: var(--color-danger-alpha-10);
  }

  .review-panel__list {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 10px 11px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }

  .review-card {
    padding: 10px 11px;
    border: 1px solid color-mix(in srgb, var(--color-border) 85%, transparent);
    border-radius: 12px;
    background: var(--color-bg);
    display: flex;
    flex-direction: column;
    gap: 7px;
    cursor: pointer;
    transition: border-color .15s ease, box-shadow .15s ease;
  }

  .review-card:hover,
  .review-card--active {
    border-color: var(--color-primary);
    box-shadow: 0 4px 14px color-mix(in srgb, var(--color-primary) 12%, transparent);
  }

  .review-card--stale {
    border-style: dashed;
    cursor: default;
  }

  .review-card__meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .review-card__line {
    font: 700 11px/1 var(--font-family-code);
    color: var(--color-primary);
  }

  .review-card__stale {
    font: 600 11px/1.2 var(--font-family-body);
    color: var(--color-warning);
    padding: 2px 6px;
    border-radius: 5px;
    background: var(--color-warning-alpha-10);
  }

  .review-card__ops {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .review-card__ops button {
    padding: 2px 6px;
    border: 0;
    border-radius: 5px;
    color: var(--color-text-gray);
    background: transparent;
    font: 11px var(--font-family-body);
    cursor: pointer;
  }

  .review-card__ops button:hover {
    color: var(--color-primary);
    background: var(--color-primary-alpha-10);
  }

  .review-card__ops .review-card__del:hover {
    color: var(--color-danger);
    background: var(--color-danger-alpha-10);
  }

  .review-card__quote {
    margin: 0;
    padding: 1px 0 1px 8px;
    border-left: 2px solid color-mix(in srgb, var(--color-border) 95%, transparent);
    color: var(--color-text-secondary);
    font-size: 11.5px;
    line-height: 1.45;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }

  .review-card__comment {
    margin: 0;
    color: var(--color-text-primary);
    font-size: 12.5px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .review-card__editor {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .review-card__editor textarea {
    width: 100%;
    padding: 7px 8px;
    border: 1px solid var(--color-primary);
    border-radius: 8px;
    color: var(--color-text-primary);
    background: var(--color-side-bg);
    font: 12.5px/1.45 var(--font-family-body);
    resize: vertical;
  }

  .review-card__editor textarea:focus {
    outline: none;
  }

  .review-card__editor-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }

  .review-card__editor-actions button {
    padding: 4px 9px;
    border: 1px solid transparent;
    border-radius: 6px;
    color: var(--color-text-secondary);
    background: transparent;
    font: 600 11px var(--font-family-body);
    cursor: pointer;
  }

  .review-card__editor-save {
    border-color: var(--color-primary) !important;
    color: var(--color-on-primary) !important;
    background: var(--color-primary) !important;
  }

  .review-card__editor-save:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .review-panel__foot {
    flex: none;
    padding: 11px 12px 12px;
    border-top: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
    background: color-mix(in srgb, var(--color-bg) 72%, transparent);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .review-panel__copy {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 8px 11px;
    border: 1px solid var(--color-primary);
    border-radius: 10px;
    color: var(--color-on-primary);
    background: var(--color-primary);
    font: 600 12px/1.2 var(--font-family-body);
    cursor: pointer;
    transition: background .15s ease;
  }

  .review-panel__copy:hover:not(:disabled) {
    background: var(--color-primary--hover);
  }

  .review-panel__copy kbd {
    font: 500 10.5px/1 var(--font-family-code);
    padding: 2px 5px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--color-on-primary) 16%, transparent);
  }

  .review-panel__privacy {
    margin: 0;
    text-align: center;
    color: var(--color-text-gray);
    font-size: 10.5px;
    line-height: 1.35;
  }
</style>
