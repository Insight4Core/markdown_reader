<script lang="ts">
  import { t } from '$lib/i18n.svelte';
  import type { ReadingDiffResult } from '$lib/reading-diff';

  interface Props {
    diff: ReadingDiffResult;
    fileName: string;
    diffOpen: boolean;
    onToggleDiff: () => void;
    onMarkRead: () => void;
  }

  let {
    diff,
    fileName,
    diffOpen,
    onToggleDiff,
    onMarkRead,
  }: Props = $props();

  let expandedIds = $state<Set<string>>(new Set());

  $effect(() => {
    void diff;
    void fileName;
    expandedIds = new Set();
  });

  function expandCollapsed(id: string) {
    const next = new Set(expandedIds);
    next.add(id);
    expandedIds = next;
  }
</script>

<div class="review-diff-wrap">
  <aside class="review-diff-banner" role="status" aria-live="polite">
    <div class="review-diff-banner__summary">
      <span class="review-diff-banner__dot" aria-hidden="true"></span>
      {#if diff.tooLarge}
        <span>{t('diff.too_large')}</span>
      {:else}
        <span>{t('diff.updated_label')}</span>
        <strong class="review-diff-banner__add">+{diff.added}</strong>
        <span class="review-diff-banner__sep">/</span>
        <strong class="review-diff-banner__del">-{diff.removed}</strong>
        <span class="review-diff-banner__unit">{t('diff.lines_unit')}</span>
      {/if}
    </div>
    <div class="review-diff-banner__actions">
      {#if !diff.tooLarge}
        <button
          type="button"
          class="review-diff-banner__btn review-diff-banner__btn--primary"
          onclick={onToggleDiff}
        >
          {diffOpen ? t('diff.back_reading') : t('diff.view_changes')}
        </button>
      {/if}
      <button type="button" class="review-diff-banner__btn" onclick={onMarkRead}>
        {t('diff.mark_read')}
      </button>
    </div>
  </aside>

  {#if diffOpen && !diff.tooLarge}
    <section class="reading-diff-view" aria-label={t('diff.header_hint')}>
      <header class="reading-diff-view__head">
        <span>{t('diff.header_hint')}</span>
        <code>{fileName}</code>
      </header>
      <div class="reading-diff-view__body">
        {#each diff.blocks as block, idx (block.type === 'collapsed' ? block.id : `rows-${idx}`)}
          {#if block.type === 'collapsed' && !expandedIds.has(block.id)}
            <button
              type="button"
              class="reading-diff-view__expand"
              onclick={() => expandCollapsed(block.id)}
            >
              ↕ {t('diff.expand_prefix')}{block.count}{t('diff.expand_suffix')}
            </button>
          {:else}
            {#each block.rows as row}
              <div
                class="diff-row"
                class:diff-row--add={row.kind === 'add'}
                class:diff-row--del={row.kind === 'del'}
              >
                <span class="diff-row__num">{row.oldLine ?? ''}</span>
                <span class="diff-row__num">{row.newLine ?? ''}</span>
                <span class="diff-row__sign">{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}</span>
                <span class="diff-row__text">{row.text || ' '}</span>
              </div>
            {/each}
          {/if}
        {/each}
      </div>
    </section>
  {/if}
</div>

<style>
  .review-diff-wrap {
    width: 100%;
    max-width: var(--reader-max-width, clamp(680px, 74cqi, 100cqi));
    margin: 0 auto;
    padding: 20px 70px 0;
  }

  .review-diff-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 14px;
    border: 1px solid color-mix(in srgb, var(--color-primary) 28%, var(--color-border));
    border-radius: 12px;
    color: var(--color-text-primary);
    background: color-mix(in srgb, var(--color-side-bg) 88%, var(--color-bg));
    font-size: 12.5px;
  }

  .review-diff-banner__summary {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .review-diff-banner__dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-success);
    margin-right: 2px;
    flex: none;
  }

  .review-diff-banner__add {
    font-family: var(--font-family-code);
    color: var(--color-success);
  }

  .review-diff-banner__del {
    font-family: var(--font-family-code);
    color: var(--color-danger);
  }

  .review-diff-banner__sep,
  .review-diff-banner__unit {
    color: var(--color-text-gray);
  }

  .review-diff-banner__actions {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .review-diff-banner__btn {
    padding: 5px 11px;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    color: var(--color-text-primary);
    background: var(--color-bg);
    font: 600 12px/1.2 var(--font-family-body);
    cursor: pointer;
    transition: border-color .15s ease, background .15s ease;
  }

  .review-diff-banner__btn:hover {
    border-color: var(--color-primary);
    color: var(--color-primary);
  }

  .review-diff-banner__btn--primary {
    border-color: var(--color-primary);
    color: var(--color-on-primary);
    background: var(--color-primary);
  }

  .review-diff-banner__btn--primary:hover {
    color: var(--color-on-primary);
    background: var(--color-primary--hover);
  }

  .reading-diff-view {
    margin: 14px 0 48px;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    overflow: hidden;
    background: var(--color-bg);
  }

  .reading-diff-view__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 9px 14px;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-side-bg);
    color: var(--color-text-gray);
    font-size: 11.5px;
  }

  .reading-diff-view__head code {
    font-family: var(--font-family-code);
    color: var(--color-text-secondary);
  }

  .reading-diff-view__body {
    overflow-x: auto;
    font: 12.5px/1.6 var(--font-family-code);
  }

  .reading-diff-view__expand {
    display: block;
    width: 100%;
    padding: 7px 14px;
    border: 0;
    border-top: 1px solid color-mix(in srgb, var(--color-border) 65%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--color-border) 65%, transparent);
    color: var(--color-primary);
    background: color-mix(in srgb, var(--color-side-bg) 72%, transparent);
    font: 500 12px/1.3 var(--font-family-body);
    text-align: left;
    cursor: pointer;
  }

  .reading-diff-view__expand:hover {
    background: var(--color-primary-alpha-10);
  }

  .diff-row {
    display: grid;
    grid-template-columns: 44px 44px 20px minmax(0, 1fr);
    padding: 1px 10px 1px 6px;
    color: var(--color-text-primary);
  }

  .diff-row--add {
    background: var(--color-success-alpha-10);
  }

  .diff-row--del {
    background: var(--color-danger-alpha-10);
  }

  .diff-row__num {
    text-align: right;
    padding-right: 8px;
    color: var(--color-text-gray);
    opacity: 0.72;
    user-select: none;
  }

  .diff-row__sign {
    text-align: center;
    font-weight: 700;
    user-select: none;
  }

  .diff-row--add .diff-row__sign {
    color: var(--color-success);
  }

  .diff-row--del .diff-row__sign {
    color: var(--color-danger);
  }

  .diff-row__text {
    white-space: pre-wrap;
    word-break: break-word;
  }

  @media (max-width: 720px) {
    .review-diff-wrap {
      padding: 16px 20px 0;
    }
  }
</style>
