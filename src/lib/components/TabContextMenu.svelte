<script lang="ts">
  import { tick } from 'svelte';
  import { fly } from 'svelte/transition';
  import { t } from '$lib/i18n.svelte';
  import { clampMenuPosition } from '$lib/tabs';

  interface Props {
    open: boolean;
    x: number;
    y: number;
    showCloseSingle?: boolean;
    canCloseOther: boolean;
    canCloseLeft: boolean;
    canCloseRight: boolean;
    canCloseAll: boolean;
    canReopen: boolean;
    isMac?: boolean;
    reducedMotion?: boolean;
    onCloseSingle: () => void;
    onCloseOther: () => void;
    onCloseRight: () => void;
    onCloseLeft: () => void;
    onReopen: () => void;
    onCloseAll: () => void;
  }

  let {
    open,
    x,
    y,
    showCloseSingle = true,
    canCloseOther,
    canCloseLeft,
    canCloseRight,
    canCloseAll,
    canReopen,
    isMac = false,
    reducedMotion = false,
    onCloseSingle,
    onCloseOther,
    onCloseRight,
    onCloseLeft,
    onReopen,
    onCloseAll,
  }: Props = $props();

  let menuEl = $state<HTMLDivElement | undefined>(undefined);
  let pos = $state({ x: 8, y: 8 });

  $effect(() => {
    if (!open) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    pos = clampMenuPosition(x, y, 240, showCloseSingle ? 260 : 224, vw, vh);
    void tick().then(() => {
      if (!menuEl || typeof window === 'undefined') return;
      pos = clampMenuPosition(
        x,
        y,
        menuEl.offsetWidth || 240,
        menuEl.offsetHeight || 240,
        window.innerWidth,
        window.innerHeight,
      );
    });
  });

  function handleMenuKeydown(event: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !menuEl) return;
    const items = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'));
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (index === -1) next = event.key === 'ArrowDown' ? 0 : items.length - 1;
    else next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  let reopenShortcut = $derived(isMac ? '⇧⌘T' : 'Ctrl+Shift+T');
</script>

{#if open}
  <div
    bind:this={menuEl}
    class="tab-context-menu"
    role="menu"
    tabindex="-1"
    aria-label={t('tabs.more_actions')}
    style:left={`${pos.x}px`}
    style:top={`${pos.y}px`}
    onkeydown={handleMenuKeydown}
    transition:fly={{ y: -4, duration: reducedMotion ? 0 : 120 }}
  >
    {#if showCloseSingle}
      <button type="button" role="menuitem" onclick={onCloseSingle}>
        <span>{t('tabs.close')}</span>
      </button>
    {/if}
    <button type="button" role="menuitem" disabled={!canCloseOther} onclick={onCloseOther}>
      <span>{t('tabs.close_other')}</span>
    </button>
    <button type="button" role="menuitem" disabled={!canCloseRight} onclick={onCloseRight}>
      <span>{t('tabs.close_right')}</span>
    </button>
    <button type="button" role="menuitem" disabled={!canCloseLeft} onclick={onCloseLeft}>
      <span>{t('tabs.close_left')}</span>
    </button>
    <span class="tab-context-menu__divider" aria-hidden="true"></span>
    <button type="button" role="menuitem" disabled={!canReopen} onclick={onReopen}>
      <span>{t('tabs.reopen_closed')}</span>
      <kbd>{reopenShortcut}</kbd>
    </button>
    <span class="tab-context-menu__divider" aria-hidden="true"></span>
    <button type="button" role="menuitem" class="tab-context-menu__danger" disabled={!canCloseAll} onclick={onCloseAll}>
      <span>{t('tabs.close_all')}</span>
    </button>
  </div>
{/if}

<style>
  .tab-context-menu {
    position: fixed;
    z-index: 70;
    display: grid;
    min-width: 232px;
    padding: 6px;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    color: var(--color-text-primary);
    background: var(--color-bg);
    box-shadow: 0 16px 40px color-mix(in srgb, var(--color-text-primary) 16%, transparent);
    user-select: none;
  }
  .tab-context-menu button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: 8px;
    color: var(--color-text-primary);
    background: transparent;
    font: 500 12px var(--font-family-body);
    text-align: left;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .tab-context-menu button:hover:not(:disabled),
  .tab-context-menu button:focus-visible:not(:disabled) {
    color: var(--color-primary);
    background: var(--color-primary-alpha-10);
    outline: none;
  }
  .tab-context-menu button:disabled {
    opacity: 0.36;
    cursor: default;
  }
  .tab-context-menu kbd {
    flex: none;
    color: var(--color-text-gray);
    font: 10px var(--font-family-body);
  }
  .tab-context-menu__danger:hover:not(:disabled),
  .tab-context-menu__danger:focus-visible:not(:disabled) {
    color: var(--color-danger) !important;
    background: var(--color-danger-alpha-10) !important;
  }
  .tab-context-menu__divider {
    height: 1px;
    margin: 4px 6px;
    background: var(--color-border);
  }
</style>
