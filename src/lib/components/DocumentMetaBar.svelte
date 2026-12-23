<script lang="ts">
  import type { DocumentFrontmatter } from '$lib/frontmatter';
  import { t } from '$lib/i18n.svelte';

  let { meta }: { meta: DocumentFrontmatter } = $props();

  const COLLAPSE_THRESHOLD = 3;
  let expanded = $state(false);

  const allExtras = $derived.by(() => {
    const items = [...meta.extra];
    if (meta.aliases.length > 0) {
      items.unshift({
        key: 'aliases',
        label: t('meta.aliases'),
        value: meta.aliases.join(', '),
        values: meta.aliases
      });
    }
    return items;
  });

  const hasOverflow = $derived(allExtras.length > COLLAPSE_THRESHOLD);
  const visibleExtras = $derived(expanded || !hasOverflow ? allExtras : allExtras.slice(0, COLLAPSE_THRESHOLD));
  const hiddenCount = $derived(Math.max(0, allExtras.length - COLLAPSE_THRESHOLD));

  const hasPrimaryFacts = $derived(
    Boolean(meta.status || meta.date || meta.updated || meta.author || meta.category)
  );
</script>

<div class="doc-meta-wrap">
<section class="doc-meta" aria-label={t('meta.section_label')}>
  {#if hasPrimaryFacts}
    <div class="doc-meta__facts">
      {#if meta.status}
        <span class="doc-meta__status">{meta.status}</span>
      {/if}
      {#if meta.category}
        <span class="doc-meta__fact">
          <small>{t('meta.category')}</small>
          <span>{meta.category}</span>
        </span>
      {/if}
      {#if meta.author}
        <span class="doc-meta__fact">
          <small>{t('meta.author')}</small>
          <span>{meta.author}</span>
        </span>
      {/if}
      {#if meta.date}
        <span class="doc-meta__fact">
          <small>{t('meta.date')}</small>
          <time>{meta.date}</time>
        </span>
      {/if}
      {#if meta.updated && meta.updated !== meta.date}
        <span class="doc-meta__fact">
          <small>{t('meta.updated')}</small>
          <time>{meta.updated}</time>
        </span>
      {/if}
    </div>
  {/if}

  {#if meta.description}
    <p class="doc-meta__description">{meta.description}</p>
  {/if}

  {#if meta.tags.length > 0}
    <div class="doc-meta__tags" aria-label={t('meta.tags')}>
      {#each meta.tags as tag}
        <span class="doc-meta__tag">#{tag}</span>
      {/each}
    </div>
  {/if}

  {#if allExtras.length > 0}
    <div class="doc-meta__extras">
      <dl class="doc-meta__grid">
        {#each visibleExtras as entry}
          <div class="doc-meta__pair">
            <dt>{entry.label}</dt>
            <dd>{entry.value}</dd>
          </div>
        {/each}
      </dl>
      {#if hasOverflow}
        <button
          type="button"
          class="doc-meta__toggle"
          aria-expanded={expanded}
          onclick={() => (expanded = !expanded)}
        >
          {expanded
            ? t('meta.collapse')
            : `${t('meta.expand_prefix')}${hiddenCount}${t('meta.expand_suffix')}`}
        </button>
      {/if}
    </div>
  {/if}
</section>
</div>

<style>
  .doc-meta-wrap {
    width: 100%;
    max-width: var(--reader-max-width, clamp(680px, 74cqi, 100cqi));
    margin: 0 auto;
    padding: 26px 70px 0;
    box-sizing: border-box;
    transition: max-width 0.15s ease;
  }

  .doc-meta {
    width: 100%;
    padding: 14px 18px;
    border: 1px solid color-mix(in srgb, var(--color-border) 72%, transparent);
    border-radius: 12px;
    background: color-mix(in srgb, var(--color-side-bg) 62%, var(--color-bg));
    color: var(--color-text-secondary);
    font-family: var(--font-family-body);
    font-size: 13px;
    line-height: 1.55;
    display: grid;
    gap: 10px;
    box-sizing: border-box;
  }

  .doc-meta__facts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
  }

  .doc-meta__status {
    display: inline-flex;
    align-items: center;
    padding: 2px 9px;
    border: 1px solid color-mix(in srgb, var(--color-primary) 34%, var(--color-border));
    border-radius: 999px;
    background: var(--color-primary-alpha-10);
    color: var(--color-primary);
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.02em;
  }

  .doc-meta__fact {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    color: var(--color-text-primary);
    font-size: 12.5px;
  }

  .doc-meta__fact small {
    color: var(--color-text-gray);
    font-size: 11px;
    font-weight: 500;
  }

  .doc-meta__description {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: 13px;
    line-height: 1.6;
  }

  .doc-meta__tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .doc-meta__tag {
    display: inline-flex;
    align-items: center;
    padding: 2px 9px;
    border: 1px solid color-mix(in srgb, var(--color-border) 82%, transparent);
    border-radius: 999px;
    background: var(--color-bg);
    color: var(--color-text-secondary);
    font-size: 11.5px;
    line-height: 1.5;
  }

  .doc-meta__extras {
    padding-top: 8px;
    border-top: 1px dashed color-mix(in srgb, var(--color-border) 75%, transparent);
    display: grid;
    gap: 8px;
  }

  .doc-meta__grid {
    margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: 6px 16px;
  }

  .doc-meta__pair {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    font-size: 12px;
  }

  .doc-meta__pair dt {
    flex: none;
    color: var(--color-text-gray);
    font-size: 11px;
    text-transform: capitalize;
  }

  .doc-meta__pair dt::after {
    content: ':';
  }

  .doc-meta__pair dd {
    margin: 0;
    min-width: 0;
    color: var(--color-text-primary);
    overflow-wrap: anywhere;
  }

  .doc-meta__toggle {
    justify-self: start;
    padding: 3px 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--color-primary);
    font: 500 11.5px var(--font-family-body);
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .doc-meta__toggle:hover {
    background: var(--color-primary-alpha-10);
  }

  @media (max-width: 760px) {
    .doc-meta-wrap {
      padding: 20px 28px 0;
    }
  }

  @media print {
    .doc-meta-wrap {
      max-width: none !important;
      padding: 0 0 16px !important;
    }

    .doc-meta {
      margin: 0 !important;
      padding: 10px 12px !important;
      border: 1px solid #d5d9df !important;
      background: #fafafa !important;
      color: #333 !important;
      break-inside: avoid;
    }

    .doc-meta__toggle {
      display: none !important;
    }
  }
</style>
