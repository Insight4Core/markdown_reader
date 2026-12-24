<script lang="ts">
  import { tick } from 'svelte';
  import { fly } from 'svelte/transition';
  import { t } from '$lib/i18n.svelte';

  interface Props {
    mode: 'hidden' | 'pill' | 'composer';
    left: number;
    top: number;
    lineStart: number;
    lineEnd: number;
    quote: string;
    quoteTruncated: boolean;
    isMac: boolean;
    reducedMotion: boolean;
    onOpenComposer: () => void;
    onSave: (comment: string) => void;
    onCancel: () => void;
  }

  let {
    mode,
    left,
    top,
    lineStart,
    lineEnd,
    quote,
    quoteTruncated,
    isMac,
    reducedMotion,
    onOpenComposer,
    onSave,
    onCancel,
  }: Props = $props();

  let draft = $state('');
  let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);

  export function hasDraftText(): boolean {
    return draft.trim().length > 0;
  }

  $effect(() => {
    if (mode === 'composer') {
      draft = '';
      void tick().then(() => textareaEl?.focus());
    } else if (mode === 'hidden') {
      draft = '';
    }
  });

  function lineLabel() {
    return lineStart === lineEnd ? `L${lineStart}` : `L${lineStart}\u2013L${lineEnd}`;
  }

  function submit() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSave(trimmed);
    draft = '';
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }
</script>

{#if mode === 'pill'}
  <div
    class="review-floating-bar"
    style:left={`${left}px`}
    style:top={`${top}px`}
    transition:fly={{ y: 4, duration: reducedMotion ? 0 : 120 }}
  >
    <button
      type="button"
      class="review-floating-bar__btn"
      onmousedown={(e) => e.preventDefault()}
      onclick={onOpenComposer}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 5v14M5 12h14"/>
      </svg>
      <span>{t('review.add_note')}</span>
    </button>
  </div>
{:else if mode === 'composer'}
  <div
    class="review-popover"
    role="dialog"
    aria-label={t('review.composer_title')}
    style:left={`${left}px`}
    style:top={`${top}px`}
    transition:fly={{ y: 6, duration: reducedMotion ? 0 : 140 }}
  >
    <header class="review-popover__head">
      <strong>{t('review.composer_title')}</strong>
      <span class="review-popover__line">{lineLabel()}</span>
    </header>
    <blockquote class="review-popover__quote">{quote}{quoteTruncated ? '\u2026' : ''}</blockquote>
    <textarea
      bind:this={textareaEl}
      bind:value={draft}
      class="review-popover__input"
      rows="3"
      placeholder={t('review.placeholder')}
      onkeydown={handleKeydown}
    ></textarea>
    <footer class="review-popover__foot">
      <span class="review-popover__hint">{isMac ? t('review.save_hint_mac') : t('review.save_hint_other')}</span>
      <div class="review-popover__actions">
        <button type="button" class="review-popover__cancel" onclick={onCancel}>{t('review.cancel')}</button>
        <button type="button" class="review-popover__save" disabled={!draft.trim()} onclick={submit}>{t('review.save')}</button>
      </div>
    </footer>
  </div>
{/if}

<style>
  .review-floating-bar {
    position: fixed;
    z-index: 120;
  }

  .review-floating-bar__btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 12px;
    border: 1px solid color-mix(in srgb, var(--color-primary) 35%, var(--color-border));
    border-radius: 999px;
    color: var(--color-on-primary);
    background: var(--color-primary);
    box-shadow: 0 8px 24px color-mix(in srgb, var(--color-text-primary) 22%, transparent);
    font: 600 12px/1.2 var(--font-family-body);
    cursor: pointer;
    white-space: nowrap;
    transition: transform .12s ease, background .15s ease;
  }

  .review-floating-bar__btn:hover {
    background: var(--color-primary--hover);
    transform: translateY(-1px);
  }

  .review-popover {
    position: fixed;
    z-index: 122;
    width: min(340px, calc(100vw - 32px));
    padding: 13px 14px;
    border: 1px solid color-mix(in srgb, var(--color-primary) 26%, var(--color-border));
    border-radius: 14px;
    color: var(--color-text-primary);
    background: color-mix(in srgb, var(--color-side-bg) 94%, var(--color-bg));
    box-shadow: 0 18px 46px color-mix(in srgb, var(--color-text-primary) 20%, transparent);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    display: flex;
    flex-direction: column;
    gap: 9px;
  }

  .review-popover__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }

  .review-popover__head strong {
    font-weight: 650;
    color: var(--color-text-primary);
  }

  .review-popover__line {
    font: 600 11px/1 var(--font-family-code);
    color: var(--color-primary);
    padding: 3px 7px;
    border-radius: 6px;
    background: var(--color-primary-alpha-10);
  }

  .review-popover__quote {
    margin: 0;
    padding: 2px 0 2px 9px;
    border-left: 2px solid var(--color-primary);
    color: var(--color-text-secondary);
    font-size: 12px;
    line-height: 1.45;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }

  .review-popover__input {
    width: 100%;
    padding: 8px 10px;
    border: 1px solid var(--color-border);
    border-radius: 9px;
    color: var(--color-text-primary);
    background: var(--color-bg);
    font: 13px/1.5 var(--font-family-body);
    resize: vertical;
    min-height: 68px;
    max-height: 180px;
  }

  .review-popover__input:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px var(--color-primary-alpha-10);
  }

  .review-popover__foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .review-popover__hint {
    color: var(--color-text-gray);
    font-size: 11px;
  }

  .review-popover__actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .review-popover__cancel,
  .review-popover__save {
    padding: 5px 11px;
    border-radius: 7px;
    font: 600 12px/1.2 var(--font-family-body);
    cursor: pointer;
    transition: background .15s ease, opacity .15s ease;
  }

  .review-popover__cancel {
    border: 1px solid transparent;
    color: var(--color-text-secondary);
    background: transparent;
  }

  .review-popover__cancel:hover {
    color: var(--color-text-primary);
    background: var(--color-primary-alpha-10);
  }

  .review-popover__save {
    border: 1px solid var(--color-primary);
    color: var(--color-on-primary);
    background: var(--color-primary);
  }

  .review-popover__save:hover:not(:disabled) {
    background: var(--color-primary--hover);
  }

  .review-popover__save:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
</style>
