import { createPortal } from 'preact/compat';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import './popup-menu.css';

export interface MenuItem {
  label: string;
  icon?: IconName;
  stamp?: string;
  checked?: boolean;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
}
export interface MenuSpec {
  title: string;
  x: number;
  y: number;
  groups: MenuItem[][];
  anchor?: HTMLElement;
}

export function PopupMenu({ menu, close }: { menu: MenuSpec; close: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = panel.current!;
    const items = Array.from(node.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const place = (coordinate: number, size: number, available: number) =>
      Math.max(6, Math.min(coordinate, available - size - 6)) + 'px';
    node.style.left = place(menu.x, node.offsetWidth, innerWidth);
    node.style.top = place(menu.y, node.offsetHeight, innerHeight);
    (items[0] ?? node).focus({preventScroll: true});
    const outside = (e: Event) => {
      if (!(e.target instanceof Node) || node.contains(e.target)) return;
      if (menu.anchor instanceof HTMLButtonElement && menu.anchor.contains(e.target)) return;
      close();
      if (e instanceof PointerEvent && e.button===0 && menu.anchor?.contains(e.target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { close(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        close();
        menu.anchor?.focus({preventScroll: true});
        return;
      }
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
        : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  // A pane clips its canvas and creates a stacking context. Keep the menu above the whole grid.
  return createPortal(<div ref={panel} class="chart-menu" role="menu" aria-label={menu.title}
    tabIndex={-1} onContextMenu={e => e.preventDefault()} onPointerDown={e => e.stopPropagation()}>
    <div class="menu-title">{menu.title}</div>
    {menu.groups.filter(group => group.length).map((group,i) =>
      <div role="group" key={i}>{group.map(item =>
        <button key={item.label} role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked} disabled={item.disabled} class={item.danger ? 'danger' : ''}
          onClick={() => { close(); item.run(); }}>
          <span>{item.stamp ?? (item.icon && <Icon name={item.icon}/>)}</span>{item.label}
          {item.checked ? <Icon name="check" size={16}/> : item.shortcut && <kbd>{item.shortcut}</kbd>}
        </button>)}</div>)}
  </div>, document.body);
}
