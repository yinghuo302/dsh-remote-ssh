export function normalizeSizes(input) {
  const list = (input || []).map(value => Number.isFinite(value) && value > 0 ? value : 1)
  const sum = list.reduce((total, value) => total + value, 0) || 1
  return list.map(value => value / sum)
}

export function repairLayout({ tabs = [], panels = [], ratios = [], activeKey }) {
  if (!panels.length) {
    if (!tabs.length) return { tabs: [], panels: [], sizes: [], activeKey: null, repaired: 'empty' }
    const key = 'p1'
    return { tabs, panels: [{ key, tabId: tabs[0].id }], sizes: [1], activeKey: key, repaired: 'refill-reuse' }
  }
  const tabIds = new Set(tabs.map(tab => tab.id))
  const shows = panel => !!(panel.tabId && tabIds.has(panel.tabId))
  const visible = panels.filter(shows)
  if (visible.length === panels.length) {
    return { tabs, panels, sizes: normalizeSizes(ratios), activeKey: activeKey || panels[0].key, repaired: null }
  }
  if (visible.length > 0) {
    const kept = panels.map((panel, index) => ({ panel, ratio: ratios[index] || 1 })).filter(entry => shows(entry.panel))
    const nextPanels = kept.map(entry => entry.panel)
    const nextActive = nextPanels.some(panel => panel.key === activeKey) ? activeKey : nextPanels[0].key
    return { tabs, panels: nextPanels, sizes: normalizeSizes(kept.map(entry => entry.ratio)), activeKey: nextActive, repaired: 'collapse' }
  }
  if (!tabs.length) return { tabs: [], panels: [], sizes: [], activeKey: null, repaired: 'empty' }
  const base = panels.find(panel => panel.key === activeKey) || panels[0]
  return { tabs, panels: [{ key: base.key, tabId: tabs[0].id }], sizes: [1], activeKey: base.key, repaired: 'refill-reuse' }
}
