/* Browser half of the provider quota bundle; shipped without a build step. */
window.__ModuleLoader__.load({
  id: '@david18284/dsh-provider-quota',
  factory(require) {
    'use strict';

    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const NS = 'provider-quota';
    const CHANNEL = '/provider-quota';
    /** Poll cadence while the popover is open, and while it is folded away. */
    const OPEN_REFRESH_MS = 60_000;
    const CLOSED_REFRESH_MS = 300_000;
    /** Remaining-share cutoffs for the warning tones, in percent left. */
    const AMBER_AT_PERCENT = 20;
    const RED_AT_PERCENT = 10;

    /**
     * Provider ids this bundle can render, keyed by the harness LLM provider id.
     * Keep in step with the Host's `PROVIDERS` map in quota.js. A future
     * provider needs a Host reader (credential + normalization) and an entry
     * here; the pill then appears only while that provider is selected.
     */
    const QUOTA_PROVIDERS = {
      'opencode-go': { label: 'OpenCode Go' },
      'commandcode-goat': { label: 'CommandCode GOAT' },
    };

    /* Dictionaries for the panel copy; en is also the structural fallback. */
    const en = {
      'group.label': '{provider} quota',
      'open': 'Show {provider} quota',
      'dialog.title': '{provider} quota',
      'close': 'Close quota',
      'window.fiveHour': '5h',
      'window.weekly': 'Weekly',
      'window.monthly': 'Monthly',
      'percentLeft': '{percent}%',
      'percentLeftLong': '{percent}% left',
      'loading': 'Checking quota…',
      'error.short': 'Quota unavailable',
      'retry': 'Retry',
      'refresh': 'Refresh quota',
      'refreshing': 'Refreshing…',
      'updated': 'Updated {time}',
      'resetsIn': 'Resets in {when}',
      'resetsAt': 'Resets {when}',
      'never': 'Reset time not reported',
      'source': 'Provider-reported',
    };
    const zh = {
      'group.label': '{provider} 额度',
      'open': '显示 {provider} 额度',
      'dialog.title': '{provider} 额度',
      'close': '关闭额度',
      'window.fiveHour': '5 小时',
      'window.weekly': '每周',
      'window.monthly': '每月',
      'percentLeft': '{percent}%',
      'percentLeftLong': '剩余 {percent}%',
      'loading': '正在查询额度…',
      'error.short': '额度不可用',
      'retry': '重试',
      'refresh': '刷新额度',
      'refreshing': '正在刷新…',
      'updated': '更新于 {time}',
      'resetsIn': '{when}后重置',
      'resetsAt': '{when}重置',
      'never': '未报告重置时间',
      'source': '服务商报告',
    };

    /** Message template for the active dictionary chain. */
    function translate(key, vars) {
      const template = en[key] ?? key;
      return template.replace(/\{(\w+)\}/g, (_match, name) =>
        vars && vars[name] !== undefined ? String(vars[name]) : `{${name}}`);
    }

    /** Clamp a percentage into the bar's drawing range. */
    function clampPercent(value) {
      const number = Number(value);
      return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 0;
    }

    /** Severity color for a remaining share, from the host theme. */
    function toneToken(remaining) {
      if (remaining <= RED_AT_PERCENT) return 'var(--dsw-alias-state-error-primary)';
      if (remaining <= AMBER_AT_PERCENT) return 'var(--dsw-alias-state-warn-primary)';
      return 'var(--dsw-alias-state-success-primary)';
    }

    /** Compact distance from now to an ISO timestamp, such as `4h 19m` or `1d 12h`. */
    function formatDistance(iso, now) {
      const target = Date.parse(iso);
      if (!Number.isFinite(target)) return '';
      const minutes = Math.max(0, Math.round(Math.abs(target - now) / 60_000));
      if (minutes < 60) return `${minutes}m`;
      const hours = Math.floor(minutes / 60);
      const restMinutes = minutes % 60;
      if (hours < 24) return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
      const days = Math.floor(hours / 24);
      const restHours = hours % 24;
      return restHours === 0 ? `${days}d` : `${days}d ${restHours}h`;
    }

    /** Local clock time for the `updated` hint. */
    function formatClock(iso) {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '—';
      return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    }

    /** Local date and time for a reset tooltip. */
    function formatMoment(iso) {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      return date.toLocaleString(undefined, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      });
    }

    /* Same compact control as the composer statistics pills: shrink-wrapped
     * anchor, transparent reading at rest, hover/expanded fill from the host. */
    const dockStyle = {
      display: 'inline-flex',
      minWidth: 0,
      fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
      lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
    };
    const pillStyle = {
      all: 'unset',
      boxSizing: 'border-box',
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      maxWidth: '100%',
      padding: '1px 8px',
      border: 'none',
      borderRadius: 'var(--dsw-radius-sm)',
      background: 'transparent',
      font: 'inherit',
      fontVariantNumeric: 'tabular-nums',
      lineHeight: 'inherit',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
    };
    const pillLabelStyle = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    };
    const pillReadingStyle = {
      flex: 'none',
      fontVariantNumeric: 'tabular-nums',
    };
    const pillSeparatorStyle = { color: 'var(--dsw-alias-separator-primary)' };
    /* Matches the host's menu material: translucent surface, backdrop blur,
     * prominent elevation, and the [data-menu-material] dark-scheme stroke. */
    const panelStyle = {
      position: 'fixed',
      zIndex: 1100,
      boxSizing: 'border-box',
      display: 'grid',
      gap: 10,
      padding: 16,
      borderRadius: 'var(--dsw-radius-lg)',
      border: 0,
      background: 'var(--dsw-specific-menu)',
      backdropFilter: 'var(--dsw-menu-backdrop-filter)',
      WebkitBackdropFilter: 'var(--dsw-menu-backdrop-filter)',
      boxShadow: 'var(--dsw-elevation-prominent)',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: 12,
      lineHeight: '18px',
    };
    const headerStyle = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      color: 'var(--dsw-alias-label-primary)',
      fontWeight: 500,
    };
    const titleStyle = { display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 };
    const titleRuleStyle = {
      marginTop: -2,
      marginBottom: 0,
      borderTop: '0.5px solid var(--dsw-alias-border-l2)',
    };
    const closeButtonStyle = {
      all: 'unset',
      cursor: 'pointer',
      color: 'var(--dsw-alias-label-tertiary)',
      fontSize: 14,
      lineHeight: '18px',
      padding: '0 2px',
      borderRadius: 4,
    };
    const rowStyle = { display: 'grid', gap: 4 };
    const rowHeadStyle = {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 12,
    };
    const rowLabelStyle = { color: 'var(--dsw-alias-label-secondary)' };
    const rowValueStyle = { fontVariantNumeric: 'tabular-nums', fontWeight: 500 };
    const rowResetStyle = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11.5 };
    const barTrackStyle = {
      display: 'block',
      height: 5,
      borderRadius: 3,
      overflow: 'hidden',
      background: 'var(--dsw-alias-interactive-bg-hover)',
    };
    const footerStyle = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingTop: 8,
      borderTop: '0.5px solid var(--dsw-alias-border-l2)',
      color: 'var(--dsw-alias-label-tertiary)',
      fontSize: 11.5,
    };
    const actionStyle = {
      all: 'unset',
      cursor: 'pointer',
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 11.5,
      lineHeight: '16px',
      padding: '2px 6px',
      borderRadius: 6,
    };
    const errorStyle = { color: 'var(--dsw-alias-state-warn-label)', fontSize: 12 };

    /** 14px gauge glyph, matching the size of host composer-pill icons. */
    function QuotaGlyph(props) {
      const color = props.color || 'currentColor';
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
        style: { flex: 'none', color },
      }, [
        h('path', {
          key: 'arc',
          d: 'M3.2 11.4a5.6 5.6 0 1 1 9.6 0',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
        h('path', {
          key: 'needle',
          d: 'M8 8l2.6-2.6',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
        h('circle', { key: 'hub', cx: 8, cy: 8, r: 1.15, fill: 'currentColor' }),
      ]);
    }

    /** One quota row: label, remaining share, bar, and reset hint. */
    function QuotaRow(props) {
      const { t, entry, now } = props;
      const remaining = clampPercent(entry.remainingPercent);
      const color = toneToken(remaining);
      const reset = entry.resetsAt ? formatDistance(entry.resetsAt, now) : '';
      const resetText = reset === ''
        ? t('never')
        : t('resetsIn', { when: reset });
      return h('div', {
        style: rowStyle,
        title: entry.resetsAt ? `${formatMoment(entry.resetsAt)}` : undefined,
      }, [
        h('div', { key: 'head', style: rowHeadStyle }, [
          h('span', { key: 'label', style: rowLabelStyle }, t(`window.${entry.id}`, {})),
          h('span', { key: 'value', style: { ...rowValueStyle, color } }, t('percentLeftLong', { percent: Math.round(remaining) })),
        ]),
        h('span', { key: 'bar', style: barTrackStyle, 'aria-hidden': true },
          h('span', {
            style: { display: 'block', width: `${remaining}%`, height: '100%', borderRadius: 3, background: color },
          })),
        h('div', { key: 'reset', style: rowResetStyle }, resetText),
      ]);
    }

    /**
     * Quota popover: rendered into the document body because the docked
     * composer creates a containing block for fixed descendants.
     */
    function QuotaPopover(props) {
      const { t, label, state, anchorRef, onClose, onRefresh } = props;
      const panelRef = React.useRef(null);
      const closeRef = React.useRef(null);
      const [position, setPosition] = React.useState(undefined);

      React.useLayoutEffect(() => {
        const place = () => {
          const anchor = anchorRef.current;
          if (anchor === null) return;
          const rect = anchor.getBoundingClientRect();
          const width = Math.min(320, window.innerWidth - 16);
          const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
          setPosition({ left, bottom: window.innerHeight - rect.top + 8, width });
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
          window.removeEventListener('resize', place);
          window.removeEventListener('scroll', place, true);
        };
      }, [anchorRef]);

      React.useEffect(() => {
        const onPointerDown = (event) => {
          const panel = panelRef.current;
          const anchor = anchorRef.current;
          if (panel !== null && event.target instanceof Node
            && (panel.contains(event.target) || (anchor !== null && anchor.contains(event.target)))) return;
          onClose(false);
        };
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onClose(true);
        };
        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        // Keep keyboard users inside the popover; Escape still closes it.
        closeRef.current?.focus();
        return () => {
          document.removeEventListener('mousedown', onPointerDown);
          document.removeEventListener('keydown', onKeyDown);
        };
      }, [anchorRef, onClose]);

      const now = Date.now();
      const children = [
        h('div', { key: 'head', style: headerStyle }, [
          h('span', { key: 'title', style: titleStyle }, [
            h(QuotaGlyph, { key: 'glyph' }),
            h('span', { key: 'text' }, t('dialog.title', { provider: label })),
          ]),
          h('button', {
            key: 'close',
            ref: closeRef,
            type: 'button',
            style: closeButtonStyle,
            onClick: () => onClose(true),
            'aria-label': t('close'),
            title: t('close'),
          }, '✕'),
        ]),
      ];

      children.push(h('div', { key: 'rule', style: titleRuleStyle }));

      if (state.status === 'loading') {
        children.push(h('div', { key: 'loading', style: rowResetStyle }, t('loading')));
      } else if (state.status === 'error') {
        children.push(h('div', { key: 'error', style: errorStyle }, state.message));
        children.push(h('div', { key: 'retry' },
          h('button', { type: 'button', style: actionStyle, onClick: onRefresh }, t('retry'))));
      } else {
        for (const entry of state.value.windows) {
          children.push(h(QuotaRow, { key: entry.id, t, entry, now }));
        }
        children.push(h('div', { key: 'footer', style: footerStyle }, [
          h('span', { key: 'updated' }, state.refreshing
            ? t('refreshing')
            : t('updated', { time: formatClock(state.value.fetchedAt) })),
          h('button', {
            key: 'refresh',
            type: 'button',
            style: actionStyle,
            onClick: onRefresh,
            disabled: state.refreshing,
            title: t('refresh'),
            'aria-label': t('refresh'),
          }, t('refresh')),
        ]));
      }

      return ReactDOM.createPortal(h('div', {
        ref: panelRef,
        'data-menu-material': '',
        role: 'dialog',
        'aria-label': t('dialog.title', { provider: label }),
        tabIndex: -1,
        style: {
          ...panelStyle,
          ...(position === undefined ? { visibility: 'hidden', left: 0, bottom: 0 } : position),
        },
      }, children), document.body);
    }

    /**
     * Composer-dock entry: a single quota button, with the windows in a popover
     * that opens on click. The dot keeps the worst window glanceable while the
     * panel is folded away.
     */
    function QuotaDock(props) {
      const t = typeof props.t === 'function' ? props.t : translate;
      const loadQuota = props.loadQuota;
      const sessionId = props.sessionId;
      const watchProvider = props.watchProvider;
      const readProvider = props.readProvider;

      // The selected model's harness provider decides whether this bundle has
      // a quota surface for the session, and which reader it asks for.
      const providerId = React.useSyncExternalStore(
        React.useCallback((notify) => watchProvider(sessionId, notify), [watchProvider, sessionId]),
        React.useCallback(() => readProvider(sessionId), [readProvider, sessionId]),
      );
      const provider = providerId == null ? undefined : QUOTA_PROVIDERS[providerId];
      const supported = provider !== undefined;
      const label = supported ? provider.label : '';

      const [open, setOpen] = React.useState(false);
      const [state, setState] = React.useState({ status: 'loading', refreshing: true });
      const [tick, setTick] = React.useState(0);
      const [hovered, setHovered] = React.useState(false);
      const buttonRef = React.useRef(null);

      const refresh = React.useCallback(() => setTick((value) => value + 1), []);
      const close = React.useCallback((returnFocus) => {
        setOpen(false);
        if (returnFocus) buttonRef.current?.focus();
      }, []);

      // Fold the popover when the selection leaves the supported providers.
      React.useEffect(() => {
        if (!supported) setOpen(false);
      }, [supported]);

      React.useEffect(() => {
        if (!supported) return undefined;
        const controller = new AbortController();
        let active = true;
        setState((previous) => previous.providerId === providerId && previous.status === 'ready'
          ? { status: 'ready', providerId, value: previous.value, refreshing: true }
          : { status: 'loading', providerId, refreshing: true });
        loadQuota(providerId, controller.signal).then((result) => {
          if (!active) return;
          if (result && result.ok === true) {
            setState({ status: 'ready', providerId, value: result.value, refreshing: false });
          } else {
            setState({
              status: 'error',
              providerId,
              message: (result && result.error && result.error.message) || t('error.short'),
              refreshing: false,
            });
          }
        }, (error) => {
          if (!active || (error && error.name === 'AbortError')) return;
          setState({
            status: 'error',
            providerId,
            message: String((error && error.message) || error),
            refreshing: false,
          });
        });
        const timer = setInterval(() => setTick((value) => value + 1), open ? OPEN_REFRESH_MS : CLOSED_REFRESH_MS);
        return () => {
          active = false;
          controller.abort();
          clearInterval(timer);
        };
      }, [loadQuota, providerId, supported, tick, t, open]);

      const current = state.providerId === providerId ? state : { status: 'loading', refreshing: true };
      const windows = current.status === 'ready' ? current.value.windows : [];
      const worstEntry = windows.length === 0
        ? undefined
        : windows.reduce((worst, entry) =>
          clampPercent(entry.remainingPercent) < clampPercent(worst.remainingPercent) ? entry : worst);
      const worstPercent = worstEntry === undefined
        ? undefined
        : Math.round(clampPercent(worstEntry.remainingPercent));
      const active = hovered || open;
      const restingColor = active ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)';
      const reading = current.status === 'loading'
        ? '…'
        : current.status === 'error' || worstEntry === undefined
          ? '—'
          : `${t(`window.${worstEntry.id}`)} ${t('percentLeft', { percent: worstPercent })}`;
      const readingColor = current.status !== 'ready'
        ? restingColor
        : worstPercent <= AMBER_AT_PERCENT
          ? toneToken(worstPercent)
          : restingColor;
      const tooltip = current.status === 'error'
        ? current.message
        : windows.length === 0
          ? t('open', { provider: label })
          : `${label} · ${windows
            .map((entry) => `${t(`window.${entry.id}`)} ${t('percentLeft', { percent: Math.round(clampPercent(entry.remainingPercent)) })}`)
            .join(' · ')}`;

      // No quota surface for the selected provider: contribute nothing at all.
      if (!supported) return null;

      return h(React.Fragment, null, [
        h('div', { key: 'dock', style: dockStyle },
          h('button', {
            ref: buttonRef,
            type: 'button',
            onClick: () => { if (open) close(false); else setOpen(true); },
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
            onFocus: () => setHovered(true),
            onBlur: () => setHovered(false),
            'aria-expanded': open,
            'aria-haspopup': 'dialog',
            'aria-label': t('open', { provider: label }),
            title: tooltip,
            style: {
              ...pillStyle,
              background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
              color: restingColor,
            },
          }, [
            h(QuotaGlyph, {
              key: 'glyph',
              color: current.status === 'ready' && worstPercent <= AMBER_AT_PERCENT ? toneToken(worstPercent) : 'currentColor',
            }),
            h('span', { key: 'label', style: pillLabelStyle }, label),
            h('span', { key: 'sep', style: pillSeparatorStyle }, '·'),
            h('span', { key: 'reading', style: { ...pillReadingStyle, color: readingColor } }, reading),
          ])),
        open
          ? h(QuotaPopover, {
            key: 'popover',
            t,
            label,
            state: current,
            anchorRef: buttonRef,
            onClose: close,
            onRefresh: refresh,
          })
          : null,
      ]);
    }

    return {
      inject: ['slots', 'connection', 'locale', 'modelDirectories'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'provider-quota: dictionaries');
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'provider-quota',
          order: 40,
          locale: NS,
          inject: () => ({
            loadQuota: (providerId, signal) =>
              ctx.connection.rpc.call(CHANNEL, 'usage', { provider: providerId }, signal),
            // Read the selected model's provider from the session's model
            // directory, so the pill follows the composer's model seat.
            watchProvider: (sessionId, notify) => {
              try {
                return ctx.modelDirectories.directoryFor(sessionId).store.subscribe(() => notify());
              } catch {
                return () => {};
              }
            },
            readProvider: (sessionId) => {
              try {
                return ctx.modelDirectories.directoryFor(sessionId).store.getSnapshot().current?.provider ?? null;
              } catch {
                return null;
              }
            },
          }),
        }, QuotaDock));
      },
    };
  },
});
