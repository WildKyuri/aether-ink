let openMenu: { button: HTMLButtonElement; menu: HTMLElement } | null = null;

export function bindRowMenus(document: Document): void {
  document.addEventListener('pointerdown', (event) => {
    if (!openMenu?.menu.matches(':popover-open') || !(event.target instanceof Node)) return;
    if (!openMenu.menu.contains(event.target) && !openMenu.button.contains(event.target)) {
      openMenu.menu.hidePopover();
    }
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !openMenu?.menu.matches(':popover-open')) return;
    event.preventDefault();
    const { menu, button } = openMenu;
    menu.hidePopover();
    button.focus({ preventScroll: true });
  }, true);
}

export function bindRowMenu(row: HTMLElement, button: HTMLButtonElement, menu: HTMLElement, id: string, name: string): void {
  const label = `Acciones de ${name}`;
  button.setAttribute('aria-label', label);
  menu.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', 'false');
  menu.popover = 'manual';
  button.popoverTargetElement = menu;
  const anchor = `--row-${CSS.escape(id)}`;
  button.style.setProperty('anchor-name', anchor);
  menu.style.setProperty('position-anchor', anchor);

  function show(): void {
    if (openMenu?.menu !== menu && openMenu?.menu.matches(':popover-open')) openMenu.menu.hidePopover();
    menu.showPopover();
    openMenu = { button, menu };
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  button.addEventListener('click', (event) => {
    event.preventDefault();
    if (menu.matches(':popover-open')) menu.hidePopover();
    else show();
  });
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!menu.contains(event.target as Node) && !menu.matches(':popover-open')) show();
  });
  menu.addEventListener('toggle', () => {
    const opened = menu.matches(':popover-open');
    button.setAttribute('aria-expanded', String(opened));
    if (!opened && openMenu?.menu === menu) openMenu = null;
  });
}
