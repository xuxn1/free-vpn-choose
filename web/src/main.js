import * as VTable from '@visactor/vtable';
import {
  Activity,
  ArrowDownUp,
  BookOpen,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Filter,
  Globe2,
  Layers,
  Link2,
  ListFilter,
  LoaderCircle,
  Moon,
  RefreshCw,
  Search,
  Server,
  Sun,
  Wifi,
  X,
  Zap,
  createIcons
} from 'lucide';
import './style.css';

const icons = {
  Activity,
  ArrowDownUp,
  BookOpen,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Filter,
  Globe2,
  Layers,
  Link2,
  ListFilter,
  LoaderCircle,
  Moon,
  RefreshCw,
  Search,
  Server,
  Sun,
  Wifi,
  X,
  Zap
};

const targets = ['google', 'telegram', 'cloudflare'];
const failedTestStatuses = new Set(['timeout', 'error', 'failed', 'unstable', 'unsupported', 'unavailable']);
const sortFields = new Set(['name', 'protocol', 'location', 'ip', 'googleMs', 'telegramMs', 'cloudflareMs', 'source']);
const regionNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
const state = {
  nodes: [],
  filtered: [],
  selectedIds: new Set(),
  removedNodeIds: { active: new Set(), all: new Set(), custom: new Set(), pool: new Set() },
  scope: 'active',
  query: '',
  protocol: 'all',
  country: 'all',
  result: 'all',
  mode: 'quick',
  sortField: 'googleMs',
  sortOrder: 'asc',
  updatedAt: null,
  sourceCount: 0,
  status: null,
  network: null,
  loading: true,
  refreshing: false,
  testing: false,
  legacyLoading: false,
  subscriptions: [],
  subscriptionsLoading: false,
  subscriptionError: '',
  importing: false,
  removingSubscription: null,
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  exporting: false,
  subscriptionUrl: null,
  subscriptionEnabled: false,
  autoCleanup: localStorage.getItem('autoCleanup') === '1',
  cleaning: false,
  poolStatus: null,
  factory: null,
  factoryBusy: false,
  egress: null,
  egressBusy: false
};

let table;
let requestId = 0;
let subscriptionsRequestId = 0;
let pollBusy = false;
let searchTimer;
let toastTimer;

document.querySelector('#app').innerHTML = `
  <div class="app-shell">
    <aside class="app-sidebar" aria-label="主导航">
      <div class="sidebar-brand">
        <span class="brand-symbol" aria-hidden="true"><span></span><span></span><span></span></span>
        <div class="brand-copy">
          <strong>节点调度台</strong>
          <span>NODE DIRECTORY</span>
        </div>
      </div>
      <nav class="sidebar-nav">
        <a class="nav-item active" href="#overview"><i data-lucide="chart-no-axes-combined"></i><span>概览</span></a>
        <a class="nav-item" href="#controls"><i data-lucide="list-filter"></i><span>节点筛选</span></a>
        <a class="nav-item" href="#tableSection"><i data-lucide="layers"></i><span>节点列表</span></a>
        <a class="nav-item" href="https://github.com/Hidashimora/free-vpn-anti-rkn" target="_blank" rel="noopener noreferrer"><i data-lucide="book-open"></i><span>订阅数据源</span><i data-lucide="external-link" class="nav-external"></i></a>
      </nav>
      <div class="sidebar-footer">
        <div class="sidebar-tip"><i data-lucide="zap"></i><span>快速测速 + 批量导出<br />节点管理一步到位</span></div>
      </div>
    </aside>

    <div class="app-main">
      <header class="app-header">
        <div class="header-leading"><span class="header-eyebrow">工作台</span><strong>订阅节点</strong></div>
        <div class="header-right">
          <span class="sync-status" id="syncStatus"><span class="status-dot"></span><span id="syncText">正在连接</span></span>
          <span class="last-updated" id="lastUpdated">等待数据</span>
          <button class="icon-button" id="themeToggle" type="button" title="切换明暗主题" aria-label="切换明暗主题"><i data-lucide="moon"></i></button>
        </div>
      </header>

      <main class="workspace">
        <section class="overview" id="overview" aria-label="节点概览">
          <div class="overview-title">
            <h1>订阅节点</h1>
            <p>集中查看、测速并导出所有订阅节点。</p>
          </div>
          <dl class="metrics">
            <div class="metric-card"><dt><i data-lucide="layers"></i>节点总数</dt><dd id="metricTotal">--</dd></div>
            <div class="metric-card"><dt><i data-lucide="activity"></i>测速可用</dt><dd id="metricReady">--</dd></div>
            <div class="metric-card"><dt><i data-lucide="globe-2"></i>覆盖地区</dt><dd id="metricRegions">--</dd></div>
            <div class="metric-card"><dt><i data-lucide="file-code"></i>订阅文件</dt><dd id="metricSources">--</dd></div>
          </dl>
        </section>

        <section class="subscription-url-card card" id="subscriptionUrlCard" aria-label="v2rayN 订阅地址" hidden>
          <div class="subscription-url-copy">
            <i data-lucide="link-2" aria-hidden="true"></i>
            <div>
              <strong>v2rayN 订阅地址</strong>
              <span id="subscriptionUrlHint">设置 OPEN_SUBSCRIPTION_TOKEN 后可获取</span>
            </div>
          </div>
          <div class="subscription-url-actions">
            <code id="subscriptionUrlValue"></code>
            <button class="button button-quiet" type="button" id="copySubscriptionUrl" disabled><i data-lucide="copy"></i><span>复制订阅地址</span></button>
          </div>
        </section>

        <section class="pool-card card" id="poolCard" aria-label="VPN 池" hidden>
          <div class="pool-info">
            <i data-lucide="shield-check" aria-hidden="true"></i>
            <div>
              <strong>VPN 池 <span class="pool-badge" id="poolBadge">自动维护</span></strong>
              <span id="poolSummary">导入时清洗去重，定时检测后自动删除不可用节点，只保留可用代理。</span>
            </div>
          </div>
          <div class="pool-actions">
            <span class="pool-meta" id="poolMeta">--</span>
            <button class="button button-quiet" type="button" id="poolRefresh" title="重新拉取 VPN 池订阅"><i data-lucide="refresh-cw"></i><span>更新池</span></button>
          </div>
        </section>

        <section class="pool-card factory-card card" id="egressCard" aria-label="本地代理出口" hidden>
          <div class="pool-info">
            <i data-lucide="network" aria-hidden="true"></i>
            <div>
              <strong>本地代理出口 <span class="pool-badge" id="egressBadge">未启动</span></strong>
              <span id="egressSummary">用 Mihomo 把当前节点暴露为本机 socks5:// 与 http:// 代理地址，可直接复制给其他客户端。</span>
            </div>
          </div>
          <div class="pool-actions factory-actions">
            <span class="pool-meta" id="egressMeta">--</span>
            <button class="button button-quiet" type="button" id="egressStart" title="启动本地 socks5/http 出口"><i data-lucide="play"></i><span>启动出口</span></button>
            <button class="button button-quiet" type="button" id="egressStop" title="停止本地出口"><i data-lucide="square"></i><span>停止</span></button>
            <button class="button button-quiet" type="button" id="copyEgressSocks" title="复制 socks5:// 代理地址"><i data-lucide="copy"></i><span>复制 SOCKS5</span></button>
            <button class="button button-quiet" type="button" id="copyEgressHttp" title="复制 http:// 代理地址"><i data-lucide="copy"></i><span>复制 HTTP</span></button>
            <button class="button button-quiet" type="button" id="copyEgressSubscription" title="复制本地出口的代理订阅（Base64）"><i data-lucide="clipboard"></i><span>复制订阅</span></button>
          </div>
        </section>

        <section class="pool-card factory-card card" id="factoryCard" aria-label="IP 库与节点工厂" hidden>
          <div class="pool-info">
            <i data-lucide="boxes" aria-hidden="true"></i>
            <div>
              <strong>IP 库 · 节点工厂 <span class="pool-badge" id="factoryBadge">自动填充</span></strong>
              <span id="factorySummary">采集 CF 优选 IP 与反代 IP，从现有 CF 节点派生入口变体，测速合格后自动加入 VPN 池。</span>
            </div>
          </div>
          <div class="pool-actions factory-actions">
            <span class="pool-meta" id="factoryMeta">--</span>
            <label class="auto-clean-toggle" title="按间隔从 IP 库派生节点，测速合格后加入 VPN 池">
              <input type="checkbox" id="factoryToggle" /><span>自动填充</span>
            </label>
            <button class="button button-quiet" type="button" id="libraryRefresh" title="重新拉取 CF 段与反代 IP 池"><i data-lucide="refresh-cw"></i><span>刷新 IP 库</span></button>
            <button class="button button-quiet" type="button" id="factoryRun" title="立即生成一轮候选并测速"><i data-lucide="zap"></i><span>立即生成</span></button>
            <button class="button button-quiet" type="button" id="copyProxyIps" title="复制反代 IP 列表，供 edgetunnel 的 PROXYIP 使用"><i data-lucide="copy"></i><span>复制反代 IP</span></button>
            <button class="button button-quiet" type="button" id="factoryPurge" title="移除全部工厂派生节点"><i data-lucide="trash-2"></i><span>清空工厂</span></button>
          </div>
        </section>

        <section class="controls card" id="controls" aria-label="节点筛选和操作">
      <div class="controls-primary">
        <div class="segmented" role="group" aria-label="订阅范围">
          <button class="segment active" type="button" data-scope="active" aria-pressed="true">当前订阅</button>
          <button class="segment" type="button" data-scope="pool" aria-pressed="false">VPN 池</button>
          <button class="segment" type="button" data-scope="all" aria-pressed="false">包含历史文件</button>
          <button class="segment" type="button" data-scope="custom" aria-pressed="false">自定义订阅</button>
        </div>
        <label class="search-field">
          <i data-lucide="search" aria-hidden="true"></i>
          <input id="searchInput" type="search" autocomplete="off" placeholder="搜索节点、IP、地点、来源" aria-label="搜索节点" />
        </label>
        <button class="button button-subtle" id="refreshButton" type="button" title="重新读取订阅文件"><i data-lucide="refresh-cw"></i><span>刷新订阅</span></button>
      </div>

      <section class="subscription-panel" id="subscriptionPanel" aria-label="自定义订阅管理" hidden>
        <div class="subscription-heading"><h2>添加自己的订阅</h2><p>导入后，在下方测试节点访问 Google、Telegram、Cloudflare 的延迟。</p></div>
        <form id="subscriptionForm" class="subscription-form">
          <label class="subscription-field subscription-content"><span>订阅地址或内容</span><textarea id="subscriptionInput" rows="3" required spellcheck="false" autocomplete="off" placeholder="粘贴 https:// 订阅地址，或节点链接、Base64、Clash YAML 内容" aria-describedby="subscriptionHelp subscriptionError"></textarea></label>
          <div class="subscription-form-side">
            <label class="subscription-field"><span>订阅名称 <small>选填</small></span><input id="subscriptionName" type="text" maxlength="100" autocomplete="off" placeholder="例如：我的订阅" /></label>
            <button class="button button-primary" id="importSubscription" type="submit">导入订阅</button>
          </div>
        </form>
        <p class="subscription-help" id="subscriptionHelp">支持多个订阅，导入后自动保存。刷新订阅可重新获取地址中的节点；粘贴的内容会保留。</p>
        <p class="subscription-error" id="subscriptionError" role="alert" hidden></p>
        <div class="subscription-list" id="subscriptionList" aria-label="已保存的订阅" aria-live="polite"></div>
      </section>

      <div class="controls-secondary">
        <div class="filter-group">
          <span class="filter-label"><i data-lucide="filter" aria-hidden="true"></i> 筛选</span>
          <label class="select-wrap"><span class="sr-only">协议</span><select id="protocolFilter"><option value="all">全部协议</option></select><i data-lucide="chevron-down" aria-hidden="true"></i></label>
          <label class="select-wrap"><span class="sr-only">地区</span><select id="countryFilter"><option value="all">全部地区</option></select><i data-lucide="chevron-down" aria-hidden="true"></i></label>
          <label class="select-wrap"><span class="sr-only">测速结果</span><select id="resultFilter"><option value="all">全部状态</option><option value="available">可用</option><option value="failed">异常 / 不稳定</option><option value="untested">未测速</option></select><i data-lucide="chevron-down" aria-hidden="true"></i></label>
        </div>
        <div class="sort-group">
          <span class="filter-label"><i data-lucide="arrow-down-up" aria-hidden="true"></i> 排序</span>
          <label class="select-wrap sort-select"><span class="sr-only">排序字段</span><select id="sortField"><option value="googleMs">Google 延迟</option><option value="telegramMs">Telegram 延迟</option><option value="cloudflareMs">Cloudflare 延迟</option><option value="name">节点名称</option><option value="protocol">协议</option><option value="location">地点</option><option value="ip">IP / 地址</option><option value="source">来源</option></select><i data-lucide="chevron-down" aria-hidden="true"></i></label>
          <label class="select-wrap direction-select"><span class="sr-only">排序方向</span><select id="sortOrder"><option value="asc">升序</option><option value="desc">降序</option></select><i data-lucide="chevron-down" aria-hidden="true"></i></label>
        </div>
      </div>

      <div class="network-strip">
        <div class="network-label"><i data-lucide="wifi" aria-hidden="true"></i><span>测速出口</span></div>
        <label class="select-wrap network-select"><span class="sr-only">测速网卡</span><select id="networkInterface"><option value="">系统默认</option></select><i data-lucide="chevron-down" aria-hidden="true"></i></label>
        <span class="network-ip" id="networkIp">出口 IP：--</span>
        <span class="network-note" id="networkNote"></span>
      </div>

      <div class="action-bar">
        <div class="selection-tools">
          <label class="select-all"><input type="checkbox" id="selectAll" /><span>全选当前结果</span></label>
          <span class="selection-count" id="selectionCount">已选 0 条</span>
          <button class="button button-quiet" type="button" id="clearSelection" disabled>清空选择</button>
        </div>
        <div class="action-buttons">
          <button class="button button-quiet" type="button" id="copySelected" disabled title="复制已选节点链接"><i data-lucide="copy"></i><span>复制所选</span></button>
          <button class="button button-quiet" type="button" id="copyFiltered" title="复制当前筛选结果的链接"><i data-lucide="clipboard"></i><span>复制列表</span></button>
          <button class="button button-export-selected" type="button" id="exportSelected" disabled title="批量导出已选节点"><i data-lucide="download"></i><span>导出选中</span></button>
          <div class="segmented test-mode" role="group" aria-label="测速模式">
            <button class="segment active" type="button" data-mode="quick" aria-pressed="true" title="每个目标测 1 次，同时测速 4 个节点">快速</button>
            <button class="segment" type="button" data-mode="accurate" aria-pressed="false" title="每个目标测 3 次取中位数，同时测速 2 个节点">精准</button>
          </div>
          <button class="button button-outline" type="button" id="testSelected" disabled title="测速已选节点"><i data-lucide="activity"></i><span>测速所选</span></button>
          <button class="button button-primary" type="button" id="testFiltered" title="测速当前筛选结果"><i data-lucide="zap"></i><span>测速列表</span></button>
          <button class="button button-outline" type="button" id="keepAvailable" disabled title="清理当前列表中三项延迟均失败的节点，保留未测速节点；刷新订阅或重新加载页面可恢复"><i data-lucide="check"></i><span>保留可用</span></button>
          <label class="auto-clean-toggle" title="测速结束后自动从订阅源删除三项延迟均失败的节点"><input type="checkbox" id="autoCleanup" /><span>测速后自动清理失败</span></label>
          <div class="export-wrap" id="exportWrap">
            <button class="button button-outline" type="button" id="exportButton" aria-expanded="false" aria-haspopup="true" title="导出节点订阅"><i data-lucide="download"></i><span>导出</span><i data-lucide="chevron-down" class="button-chevron"></i></button>
            <div class="export-menu" id="exportMenu" hidden>
              <label class="menu-label" for="exportRange">导出范围</label>
              <select id="exportRange"><option value="filtered">当前筛选结果</option><option value="selected" disabled>已选节点</option></select>
              <div class="menu-divider"></div>
              <button type="button" data-export="links"><span>原始链接</span><small>TXT · v2rayN 直接导入</small></button>
              <button type="button" data-export="base64"><span>Base64 订阅</span><small>TXT · 订阅地址内容</small></button>
              <button type="button" data-export="clash"><span>Clash 配置</span><small>YAML · 兼容节点</small></button>
              <div class="menu-divider"></div>
              <button type="button" data-copy-export="base64"><span>复制 Base64 订阅</span></button>
              <button type="button" data-copy-export="clash"><span>复制 Clash YAML</span></button>
              <button type="button" data-copy-export="proxy"><span>复制代理地址列表</span><small>TXT · socks5:// 与 http://</small></button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="notice-area" id="noticeArea" aria-live="polite"></section>

    <section class="table-section card" id="tableSection" aria-label="节点列表">
      <div class="table-heading">
        <div><h2>节点列表</h2><span class="table-count" id="tableCount">正在加载</span></div>
        <span class="table-hint">响应延迟 · ms</span>
      </div>
      <div class="table-viewport" id="tableViewport">
        <div class="table-host" id="tableHost"></div>
        <div class="table-empty" id="tableEmpty" hidden>
          <i data-lucide="server" aria-hidden="true"></i>
          <strong id="emptyTitle">没有节点</strong>
          <span id="emptyDescription">请调整筛选条件。</span>
        </div>
      </div>
      <div class="table-footer"><span id="footerSummary">--</span><span id="footerHint">节点链接可直接粘贴至 v2rayN</span></div>
    </section>
      </main>
    </div>
  </div>

  <div class="modal-mask" id="exportDialog" hidden>
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="exportDialogTitle">
      <div class="modal-header">
        <div><h2 id="exportDialogTitle">导出选中节点</h2><p id="exportDialogSummary">已选 0 条节点</p></div>
        <button class="icon-button" id="exportDialogClose" type="button" aria-label="关闭"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body">
        <p class="modal-label">选择导出格式</p>
        <label class="format-option"><input type="radio" name="exportFormat" value="links" checked /><span class="format-icon"><i data-lucide="link-2"></i></span><span><strong>原始链接</strong><small>TXT · v2rayN 直接导入</small></span></label>
        <label class="format-option"><input type="radio" name="exportFormat" value="base64" /><span class="format-icon"><i data-lucide="clipboard"></i></span><span><strong>Base64 订阅</strong><small>TXT · 订阅地址内容</small></span></label>
        <label class="format-option"><input type="radio" name="exportFormat" value="clash" /><span class="format-icon"><i data-lucide="file-code"></i></span><span><strong>Clash 配置</strong><small>YAML · 兼容节点</small></span></label>
        <label class="format-option"><input type="radio" name="exportFormat" value="proxy" /><span class="format-icon"><i data-lucide="network"></i></span><span><strong>代理地址列表</strong><small>TXT · socks5:// 与 http://</small></span></label>
      </div>
      <div class="modal-footer">
        <button class="button button-quiet" type="button" id="exportDialogCancel">取消</button>
        <button class="button button-primary" type="button" id="exportDialogConfirm"><i data-lucide="download"></i><span>下载文件</span></button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>
`;

createIcons({ icons, attrs: { 'stroke-width': 1.8, 'aria-hidden': 'true' } });

const $ = selector => document.querySelector(selector);

const tableThemes = {
  light: {
    defaultStyle: { fontFamily: 'Public Sans, Segoe UI, Microsoft YaHei, sans-serif', fontSize: 12.5, color: '#3f4a53', bgColor: '#ffffff', borderColor: '#e8edf1', padding: [0, 14, 0, 14] },
    headerStyle: { fontFamily: 'Public Sans, Segoe UI, Microsoft YaHei, sans-serif', fontSize: 11.5, fontWeight: 600, color: '#6b7785', bgColor: '#f6f8fa', borderColor: '#e4eaf0', padding: [0, 14, 0, 14] },
    bodyStyle: { bgColor: '#ffffff', borderColor: '#f0f3f6' },
    selectionStyle: { cellBgColor: 'rgba(35, 164, 105, 0.08)', cellBorderColor: '#9dd7b6' },
    frameStyle: { borderColor: '#e4eaf0', borderLineWidth: 0 }
  },
  dark: {
    defaultStyle: { fontFamily: 'Public Sans, Segoe UI, Microsoft YaHei, sans-serif', fontSize: 12.5, color: '#d6dee5', bgColor: '#18181b', borderColor: '#2d2d33', padding: [0, 14, 0, 14] },
    headerStyle: { fontFamily: 'Public Sans, Segoe UI, Microsoft YaHei, sans-serif', fontSize: 11.5, fontWeight: 600, color: '#9aa6b2', bgColor: '#232327', borderColor: '#33333a', padding: [0, 14, 0, 14] },
    bodyStyle: { bgColor: '#18181b', borderColor: '#27272c' },
    selectionStyle: { cellBgColor: 'rgba(74, 222, 128, 0.10)', cellBorderColor: '#3f8f64' },
    frameStyle: { borderColor: '#33333a', borderLineWidth: 0 }
  }
};

function tableTextColors() {
  return state.theme === 'dark'
    ? { name: '#f1f5f9', muted: '#93a1af', ip: '#a6b4c2', source: '#7d8b99', link: '#4ade80', header: '#9aa6b2' }
    : { name: '#242f3a', muted: '#637181', ip: '#5b6b7a', source: '#8896a3', link: '#15803d', header: '#334155' };
}

function latencyColor(display, isHeader = false) {
  const dark = state.theme === 'dark';
  if (isHeader) return dark ? '#9aa6b2' : '#334155';
  if (display === '超时' || display === '失败' || display === '不支持' || display === '不可用') return dark ? '#fca5a5' : '#dc2626';
  if (display === '不稳定') return dark ? '#fcd34d' : '#b45309';
  if (display === '测速中') return dark ? '#7dd3fc' : '#0284c7';
  if (display === '--') return dark ? '#71717a' : '#a1a1aa';
  return dark ? '#4ade80' : '#15803d';
}

function applyTheme(theme, persist = true) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', state.theme === 'dark' ? '#18181b' : '#ffffff');
  if (persist) {
    try { localStorage.setItem('vpn-dashboard-theme', state.theme); } catch {}
  }
  const toggle = $('#themeToggle');
  if (toggle) {
    toggle.innerHTML = `<i data-lucide="${state.theme === 'dark' ? 'sun' : 'moon'}"></i>`;
    createIcons({ icons, attrs: { 'stroke-width': 1.8, 'aria-hidden': 'true' } });
  }
  if (table) {
    table.updateTheme(tableThemes[state.theme]);
    table.setRecords(state.filtered, { sortState: { field: state.sortField, order: state.sortOrder } });
  }
}

try {
  const saved = localStorage.getItem('vpn-dashboard-theme');
  if (saved === 'dark' || saved === 'light') state.theme = saved;
  else if (window.matchMedia('(prefers-color-scheme: dark)').matches) state.theme = 'dark';
} catch {}
document.documentElement.dataset.theme = state.theme;

async function request(path, options = {}) {
  const response = await fetch(path, options);
  if (!response.ok) {
    let message = `请求失败（${response.status}）`;
    try {
      const body = await response.json();
      message = body.error || body.message || message;
    } catch {}
    throw new Error(message);
  }
  return response;
}

function showToast(message, error = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.toggle('is-error', error);
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3500);
}

function formatTime(value) {
  if (!value) return '尚未更新';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '尚未更新';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date);
}

function formatLatency(test) {
  if (Number.isFinite(test?.latency) && test.latency >= 0) return `${Math.round(test.latency)} ms`;
  switch (test?.status) {
    case 'timeout': return '超时';
    case 'error':
    case 'failed': return test.error?.includes('超时') ? '超时' : '失败';
    case 'unstable': return '不稳定';
    case 'unsupported': return '不支持';
    case 'testing':
    case 'pending': return '测速中';
    case 'unavailable': return '不可用';
    default: return '--';
  }
}

function latencyValue(test) {
  return Number.isFinite(test?.latency) && test.latency >= 0 ? test.latency : null;
}

function countryLabel(country) {
  if (!country) return '';
  try { return regionNames.of(country.toUpperCase()) || country; }
  catch { return country; }
}

function normalizeNode(node) {
  const location = [countryLabel(node.country), node.city].filter(Boolean).join(' · ') || '未知地区';
  return {
    ...node,
    id: String(node.id),
    name: node.name || `${node.protocol || '节点'} ${node.host || ''}`,
    protocol: (node.protocol || '未知').toUpperCase(),
    location,
    ip: node.ip || node.host || '--',
    source: node.source || '--',
    googleMs: latencyValue(node.tests?.google),
    telegramMs: latencyValue(node.tests?.telegram),
    cloudflareMs: latencyValue(node.tests?.cloudflare),
    googleDisplay: formatLatency(node.tests?.google),
    telegramDisplay: formatLatency(node.tests?.telegram),
    cloudflareDisplay: formatLatency(node.tests?.cloudflare),
    copyAction: node.link ? '复制' : 'YAML',
    selected: state.selectedIds.has(String(node.id))
  };
}

function compareText(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), 'zh-CN', { numeric: true });
}

function compareLatency(a, b) {
  const validA = typeof a === 'number' && Number.isFinite(a);
  const validB = typeof b === 'number' && Number.isFinite(b);
  if (!validA && !validB) return 0;
  if (!validA) return 1;
  if (!validB) return -1;
  return a - b;
}

function vtableComparator(compare) {
  return (a, b, order) => {
    const result = compare(a, b);
    // Keep unavailable latencies at the end in both directions.
    if (compare === compareLatency && (a == null || b == null)) return Math.sign(result);
    return Math.sign(order === 'desc' ? -result : result);
  };
}

const latencyStyle = displayField => ({ row, col, table: currentTable }) => {
  if (row === 0) return tableTextColors().header;
  const record = currentTable.getCellOriginRecord(col, row);
  return latencyColor(record?.[displayField]);
};

const columns = [
  { field: 'selected', title: '', width: 48, minWidth: 44, maxWidth: 52, headerType: 'checkbox', cellType: 'checkbox', checked: ({ dataValue }) => Boolean(dataValue), disableColumnResize: true },
  { field: 'name', title: '节点名称', width: 265, minWidth: 160, sort: vtableComparator(compareText), style: { fontWeight: 600, color: () => tableTextColors().name } },
  { field: 'protocol', title: '协议', width: 105, minWidth: 84, maxWidth: 130, sort: vtableComparator(compareText), style: { color: () => tableTextColors().muted } },
  { field: 'location', title: '地点', width: 180, minWidth: 110, sort: vtableComparator(compareText), style: { color: () => tableTextColors().muted } },
  { field: 'ip', title: 'IP / 地址', width: 166, minWidth: 120, sort: vtableComparator(compareText), style: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, color: () => tableTextColors().ip } },
  { field: 'googleMs', title: 'Google', width: 111, minWidth: 92, maxWidth: 150, sort: vtableComparator(compareLatency), fieldFormat: record => record.googleDisplay, style: { color: latencyStyle('googleDisplay'), fontWeight: 600 } },
  { field: 'telegramMs', title: 'Telegram', width: 122, minWidth: 100, maxWidth: 160, sort: vtableComparator(compareLatency), fieldFormat: record => record.telegramDisplay, style: { color: latencyStyle('telegramDisplay'), fontWeight: 600 } },
  { field: 'cloudflareMs', title: 'Cloudflare', width: 130, minWidth: 106, maxWidth: 170, sort: vtableComparator(compareLatency), fieldFormat: record => record.cloudflareDisplay, style: { color: latencyStyle('cloudflareDisplay'), fontWeight: 600 } },
  { field: 'source', title: '来源文件', width: 180, minWidth: 110, sort: vtableComparator(compareText), style: { color: () => tableTextColors().source, fontSize: 12 } },
  { field: 'copyAction', title: '', width: 64, minWidth: 52, maxWidth: 72, disableColumnResize: true, style: { color: () => tableTextColors().link, fontWeight: 600, textAlign: 'center', cursor: 'pointer' } }
];

function makeTable() {
  table = new VTable.ListTable({
    container: $('#tableHost'),
    columns,
    records: [],
    widthMode: 'adaptive',
    heightMode: 'standard',
    defaultRowHeight: 47,
    defaultHeaderRowHeight: 46,
    frozenColCount: window.matchMedia('(max-width: 760px)').matches ? 1 : 2,
    hover: { highlightMode: 'row' },
    select: { highlightMode: 'row', headerSelectMode: 'body' },
    sortState: { field: state.sortField, order: state.sortOrder },
    theme: tableThemes[state.theme]
  });

  table.on(VTable.TABLE_EVENT_TYPE.CHECKBOX_STATE_CHANGE, event => {
    if (event.row === 0) {
      for (const node of state.filtered) {
        node.selected = event.checked;
        if (event.checked) state.selectedIds.add(node.id);
        else state.selectedIds.delete(node.id);
      }
    } else {
      const node = table.getCellOriginRecord(event.col, event.row);
      if (!node) return;
      node.selected = event.checked;
      if (event.checked) state.selectedIds.add(node.id);
      else state.selectedIds.delete(node.id);
    }
    renderSelection();
  });

  table.on(VTable.TABLE_EVENT_TYPE.CLICK_CELL, event => {
    if (event.row < 1 || event.col !== columns.length - 1) return;
    const node = table.getCellOriginRecord(event.col, event.row);
    if (node) copyLinks([node]);
  });

  table.on(VTable.TABLE_EVENT_TYPE.SORT_CLICK, event => {
    if (!sortFields.has(event.field)) return;
    state.sortField = event.field;
    state.sortOrder = event.order === 'desc' ? 'desc' : 'asc';
    $('#sortField').value = state.sortField;
    $('#sortOrder').value = state.sortOrder;
  });
}

function renderFilterOptions() {
  const protocolSelect = $('#protocolFilter');
  const countrySelect = $('#countryFilter');
  const protocols = [...new Set(state.nodes.map(node => node.protocol).filter(Boolean))].sort(compareText);
  const countries = [...new Set(state.nodes.map(node => node.country).filter(Boolean))].sort(compareText);
  protocolSelect.replaceChildren(new Option('全部协议', 'all'), ...protocols.map(value => new Option(value, value)));
  countrySelect.replaceChildren(new Option('全部地区', 'all'), ...countries.map(value => new Option(countryLabel(value), value)));
  if (!protocols.includes(state.protocol)) state.protocol = 'all';
  if (!countries.includes(state.country)) state.country = 'all';
  protocolSelect.value = state.protocol;
  countrySelect.value = state.country;
}

function matchesResult(node) {
  if (state.result === 'all') return true;
  const tests = targets.map(target => node.tests?.[target]);
  if (state.result === 'available') return tests.some(test => test?.status === 'ok' || Number.isFinite(test?.latency));
  if (state.result === 'failed') return tests.some(test => ['timeout', 'error', 'failed', 'unstable', 'unsupported', 'unavailable'].includes(test?.status));
  return tests.every(test => !test || ['untested', 'pending'].includes(test.status));
}

function isFullyFailed(node) {
  return targets.every(target => {
    const test = node.tests?.[target];
    return failedTestStatuses.has(test?.status) && latencyValue(test) === null;
  });
}

function renderCleanupButton() {
  const busy = state.loading || state.testing || state.refreshing || state.importing || state.cleaning || Boolean(state.removingSubscription) || state.scope === 'all' && state.legacyLoading;
  $('#keepAvailable').disabled = busy || !state.filtered.some(isFullyFailed);
}

async function cleanupFailedNodes(showMessage = true) {
  if (state.cleaning) return;
  state.cleaning = true;
  renderCleanupButton();
  try {
    const response = await request('/api/cleanup-failed', {
      method: 'POST',
      body: JSON.stringify({ scope: state.scope, allSitesRequired: true }),
    });
    const result = await response.json();
    if (showMessage) showToast(result.message || '清理完成');
    await loadNodes();
    return result;
  } catch (error) {
    if (showMessage) showToast(error.message || '清理失败');
  } finally {
    state.cleaning = false;
    renderCleanupButton();
  }
}

async function loadSubscriptionUrl() {
  try {
    const result = await (await request('/api/subscription-url')).json();
    state.subscriptionEnabled = Boolean(result.enabled);
    state.subscriptionUrl = result.url || null;
  } catch {
    state.subscriptionEnabled = false;
    state.subscriptionUrl = null;
  }
  const card = $('#subscriptionUrlCard');
  card.hidden = !state.subscriptionEnabled;
  $('#subscriptionUrlValue').textContent = state.subscriptionUrl || '';
  $('#subscriptionUrlHint').textContent = state.subscriptionEnabled ? '可直接添加到 v2rayN 的订阅地址' : '设置 OPEN_SUBSCRIPTION_TOKEN 后可获取';
  $('#copySubscriptionUrl').disabled = !state.subscriptionUrl;
}

async function loadPoolStatus() {
  try {
    state.poolStatus = await (await request('/api/pool/status')).json();
  } catch {
    state.poolStatus = null;
  }
  renderPoolStatus();
}

function renderPoolStatus() {
  const pool = state.poolStatus;
  const card = $('#poolCard');
  card.hidden = !pool?.enabled;
  if (!pool?.enabled) return;
  const interval = pool.checkIntervalMs ? `${Math.round(pool.checkIntervalMs / 60000)} 分钟` : '定时';
  $('#poolBadge').textContent = pool.autoClean ? `自动维护 · 每 ${interval}` : '已启用';
  $('#poolMeta').textContent = `${Number(pool.nodeCount || 0).toLocaleString('zh-CN')} 个节点 · 更新 ${formatTime(pool.lastRefresh)}`;
  $('#poolSummary').textContent = pool.error
    ? `VPN 池异常：${pool.error}`
    : '导入时清洗去重，定时检测后自动删除不可用节点，只保留可用代理。';
  $('#poolRefresh').disabled = Boolean(pool.refreshing);
}

async function loadEgressStatus() {
  try {
    state.egress = await (await request('/api/egress/status')).json();
  } catch {
    state.egress = null;
  }
  renderEgressStatus();
}

function renderEgressStatus() {
  const egress = state.egress;
  const available = egress && typeof egress.available === 'boolean';
  $('#egressCard').hidden = !available;
  if (!available) return;
  const busy = state.egressBusy;
  const addresses = egress.addresses || null;
  $('#egressBadge').textContent = busy ? '启动中' : egress.running ? '运行中' : '未启动';
  $('#egressSummary').textContent = egress.error
    ? `本地出口异常：${egress.error}`
    : '用 Mihomo 把当前节点暴露为本机 socks5:// 与 http:// 代理地址，可直接复制给其他客户端。';
  $('#egressMeta').textContent = egress.running
    ? `${egress.nodeCount || 0} 个节点 · ${addresses?.socks || ''}`
    : '未启动';
  $('#egressStart').disabled = busy || egress.running || egress.available === false;
  $('#egressStop').disabled = busy || !egress.running;
  $('#copyEgressSocks').disabled = busy || !addresses;
  $('#copyEgressHttp').disabled = busy || !addresses;
  $('#copyEgressSubscription').disabled = busy || !addresses;
}

async function startEgress() {
  if (state.egressBusy) return;
  state.egressBusy = true;
  renderEgressStatus();
  try {
    const scope = state.scope === 'custom' ? 'custom' : state.scope === 'pool' ? 'pool' : 'active';
    const ids = state.selectedIds.size ? [...state.selectedIds] : null;
    state.egress = await (await request('/api/egress/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, ids })
    })).json();
    showToast(state.egress.error ? state.egress.error : '本地出口已启动');
  } catch (error) {
    showToast(error.message || '启动本地出口失败', true);
  } finally {
    state.egressBusy = false;
    renderEgressStatus();
  }
}

async function stopEgress() {
  state.egressBusy = true;
  renderEgressStatus();
  try {
    state.egress = await (await request('/api/egress/stop', { method: 'POST' })).json();
    showToast('本地出口已停止');
  } catch (error) {
    showToast(error.message || '停止本地出口失败', true);
  } finally {
    state.egressBusy = false;
    renderEgressStatus();
  }
}

async function copyEgressAddress(kind) {
  const addresses = state.egress?.addresses;
  if (!addresses) return;
  try {
    await navigator.clipboard.writeText(addresses[kind]);
    showToast(`已复制 ${addresses[kind]}`);
  } catch {
    showToast('复制失败，请检查剪贴板权限', true);
  }
}

async function copyEgressSubscription() {
  try {
    const response = await request('/api/egress/subscription?format=base64');
    await navigator.clipboard.writeText(await response.text());
    showToast('已复制本地出口代理订阅');
  } catch (error) {
    showToast(error.message || '复制失败', true);
  }
}

async function loadFactoryStatus() {
  try {
    state.factory = await (await request('/api/factory/status')).json();
  } catch {
    state.factory = null;
  }
  renderFactoryStatus();
}

function renderFactoryStatus() {
  const factory = state.factory;
  const available = factory && typeof factory.enabled === 'boolean';
  $('#factoryCard').hidden = !available;
  if (!available) return;
  const library = factory.library || {};
  const entry = library.entry || {};
  const proxy = library.proxy || {};
  const target = Number(factory.targetSize) || 0;
  const poolCount = Number(factory.poolCount) || 0;
  const derived = Number(factory.derivedCount) || 0;
  const last = factory.last || null;
  const busy = Boolean(factory.running) || state.factoryBusy;
  $('#factoryBadge').textContent = busy ? '生成中' : factory.enabled ? '自动填充' : '已暂停';
  const problems = [entry.error, proxy.error].filter(Boolean);
  $('#factorySummary').textContent = problems.length
    ? `IP 库异常：${problems[0]}`
    : '采集 CF 优选 IP 与反代 IP，从现有 CF 节点派生入口变体，测速合格后自动加入 VPN 池。';
  let meta = `池 ${poolCount}/${target} · 工厂 ${derived}`;
  if (last && Number(last.promoted)) meta += ` · 上轮 +${Number(last.promoted)}`;
  if (factory.lastRun) meta += ` · ${formatTime(factory.lastRun)}`;
  $('#factoryMeta').textContent = meta;
  $('#factoryToggle').checked = Boolean(factory.enabled);
  $('#factoryToggle').disabled = busy;
  $('#factoryRun').disabled = busy || !factory.enabled || state.testing || state.status?.probeAvailable === false;
  $('#libraryRefresh').disabled = busy;
  $('#copyProxyIps').disabled = !(Number(proxy.total) > 0);
  $('#factoryPurge').disabled = busy || derived === 0;
}

async function refreshIpLibrary() {
  const button = $('#libraryRefresh');
  button.disabled = true;
  try {
    const status = await (await request('/api/ip-library/refresh', { method: 'POST' })).json();
    if (state.factory) state.factory.library = status;
    showToast('IP 库已刷新');
    await loadFactoryStatus();
  } catch (error) {
    showToast(`刷新 IP 库失败：${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

async function runFactoryNow() {
  if (state.factoryBusy) return;
  state.factoryBusy = true;
  renderFactoryStatus();
  try {
    const result = await (await request('/api/factory/run', { method: 'POST' })).json();
    showToast(result.message || '已开始生成');
    await loadFactoryStatus();
  } catch (error) {
    showToast(error.message || '生成失败', true);
  } finally {
    state.factoryBusy = false;
    renderFactoryStatus();
  }
}

async function copyProxyIps() {
  try {
    const data = await (await request('/api/ip-library/proxyips?limit=1000')).json();
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) return showToast('反代 IP 池为空', true);
    await navigator.clipboard.writeText(items.map(item => `${item.ip}:${item.port}`).join('\n'));
    showToast(`已复制 ${items.length.toLocaleString('zh-CN')} 个反代 IP`);
  } catch (error) {
    showToast(`复制失败：${error.message}`, true);
  }
}

async function purgeFactoryNodes() {
  if (!window.confirm('确定移除全部工厂派生节点？VPN 池中的其他节点不受影响。')) return;
  try {
    const result = await (await request('/api/factory/purge', { method: 'POST' })).json();
    showToast(result.message || '已清空工厂节点');
    await loadFactoryStatus();
    if (state.scope === 'pool') await loadNodes();
  } catch (error) {
    showToast(error.message || '清空失败', true);
  }
}

function keepAvailableNodes() {
  if ($('#keepAvailable').disabled) return;
  const removedIds = new Set(state.filtered.filter(isFullyFailed).map(node => node.id));
  for (const id of removedIds) {
    state.removedNodeIds[state.scope].add(id);
    state.selectedIds.delete(id);
  }
  state.nodes = state.nodes.filter(node => !removedIds.has(node.id));
  renderFilterOptions();
  applyFilters();
  renderMetrics();
  showToast(`已清理 ${removedIds.size.toLocaleString('zh-CN')} 条全部测速失败的节点，重新加载页面可恢复`);
}

function applyFilters() {
  const query = state.query.trim().toLocaleLowerCase();
  state.filtered = state.nodes.filter(node => {
    if (state.protocol !== 'all' && node.protocol !== state.protocol) return false;
    if (state.country !== 'all' && node.country !== state.country) return false;
    if (!matchesResult(node)) return false;
    if (!query) return true;
    return [node.name, node.host, node.ip, node.location, node.protocol, node.source, node.port].some(value => String(value ?? '').toLocaleLowerCase().includes(query));
  });
  table.setRecords(state.filtered, { sortState: { field: state.sortField, order: state.sortOrder } });
  const empty = state.filtered.length === 0;
  $('#tableEmpty').hidden = !empty;
  $('#emptyTitle').textContent = state.loading ? '正在读取节点' : state.nodes.length === 0 ? '暂无节点' : '没有匹配的节点';
  $('#emptyDescription').textContent = state.loading ? '请稍候。' : state.nodes.length === 0 ? state.scope === 'custom' ? '在上方添加订阅地址或粘贴订阅内容。' : '点击刷新订阅读取数据。' : '请调整搜索词或筛选条件。';
  $('#tableCount').textContent = `${state.filtered.length.toLocaleString('zh-CN')} 条${state.filtered.length !== state.nodes.length ? ` / 共 ${state.nodes.length.toLocaleString('zh-CN')} 条` : ''}`;
  $('#footerSummary').textContent = `${state.filtered.length.toLocaleString('zh-CN')} 条当前结果 · ${state.selectedIds.size.toLocaleString('zh-CN')} 条已选`;
  $('#copyFiltered').disabled = !state.filtered.some(node => node.link);
  $('#testFiltered').disabled = empty || state.testing || state.refreshing || state.importing || Boolean(state.removingSubscription) || state.status?.probeAvailable === false;
  $('#exportButton').disabled = empty;
  renderSelection();
  renderCleanupButton();
}

function renderSelection() {
  const count = state.selectedIds.size;
  const visibleSelected = state.filtered.filter(node => state.selectedIds.has(node.id)).length;
  const selectAll = $('#selectAll');
  selectAll.checked = state.filtered.length > 0 && visibleSelected === state.filtered.length;
  selectAll.indeterminate = visibleSelected > 0 && visibleSelected < state.filtered.length;
  selectAll.disabled = state.filtered.length === 0;
  $('#selectionCount').textContent = `已选 ${count.toLocaleString('zh-CN')} 条`;
  $('#clearSelection').disabled = count === 0;
  $('#copySelected').disabled = !selectedNodes().some(node => node.link);
  $('#exportSelected').disabled = count === 0 || state.exporting;
  $('#exportDialogSummary').textContent = `已选 ${count.toLocaleString('zh-CN')} 条节点，将导出到可导入的订阅文件。`;
  $('#testSelected').disabled = count === 0 || state.testing || state.refreshing || state.importing || Boolean(state.removingSubscription) || state.status?.probeAvailable === false;
  $('#exportRange').querySelector('[value="selected"]').disabled = count === 0;
  if (!count && $('#exportRange').value === 'selected') $('#exportRange').value = 'filtered';
  $('#footerSummary').textContent = `${state.filtered.length.toLocaleString('zh-CN')} 条当前结果 · ${count.toLocaleString('zh-CN')} 条已选`;
}

function renderMetrics() {
  $('#metricTotal').textContent = state.nodes.length.toLocaleString('zh-CN');
  $('#metricReady').textContent = state.nodes.filter(node => targets.some(target => node.tests?.[target]?.status === 'ok' || Number.isFinite(node.tests?.[target]?.latency))).length.toLocaleString('zh-CN');
  $('#metricRegions').textContent = new Set(state.nodes.map(node => node.country).filter(Boolean)).size.toLocaleString('zh-CN');
  $('#metricSources').textContent = Number(state.sourceCount || 0).toLocaleString('zh-CN');
  $('#lastUpdated').textContent = `数据更新 ${formatTime(state.updatedAt)}`;
  $('#footerHint').textContent = state.nodes.some(node => !node.link) ? 'Clash 节点请使用 Clash YAML 导出' : '节点链接可直接粘贴至 v2rayN';
}

function renderStatus() {
  const status = state.status;
  state.testing = Boolean(status?.testing);
  if (typeof status?.legacyLoading === 'boolean') state.legacyLoading = status.legacyLoading;
  const sourceError = state.scope === 'custom' ? status?.customSourceError : status?.sourceError;
  const mutating = state.importing || Boolean(state.removingSubscription);
  const busy = state.refreshing || state.testing || mutating;
  $('#syncStatus').classList.toggle('is-busy', busy);
  $('#syncStatus').classList.toggle('is-error', Boolean(sourceError));
  $('#syncText').textContent = state.importing ? '正在导入订阅' : state.refreshing ? '正在刷新订阅' : state.testing ? '正在测速' : sourceError ? '部分订阅失败' : '数据已连接';
  $('#refreshButton').disabled = busy || state.scope === 'custom' && !state.subscriptions.some(item => item.url);
  $('#refreshButton').classList.toggle('is-spinning', state.refreshing);
  $('#testFiltered').disabled = state.filtered.length === 0 || busy || status?.probeAvailable === false;
  $('#testSelected').disabled = state.selectedIds.size === 0 || busy || status?.probeAvailable === false;
  const progress = status?.progress;
  const notices = [];
  if (state.testing && progress?.total) {
    notices.push(`<div class="notice progress-notice"><div><strong>正在测速</strong><span>${Number(progress.done || 0).toLocaleString('zh-CN')} / ${Number(progress.total).toLocaleString('zh-CN')}</span></div><div class="progress-track"><span style="width:${Math.min(100, Math.max(0, (progress.done || 0) / progress.total * 100))}%"></span></div></div>`);
  }
  if (state.scope === 'all' && state.legacyLoading) notices.push('<div class="notice notice-info">正在读取历史文件，节点列表会继续更新。</div>');
  if (status?.probeAvailable === false) notices.push(`<div class="notice notice-warning" id="probeNotice"></div>`);
  if (sourceError) notices.push(`<div class="notice notice-warning" id="sourceNotice"></div>`);
  if (state.network?.warning) notices.push(`<div class="notice notice-warning" id="networkNotice"></div>`);
  $('#noticeArea').innerHTML = notices.join('');
  if ($('#probeNotice')) $('#probeNotice').textContent = status.probeMessage || '测速服务当前不可用。';
  if ($('#sourceNotice')) $('#sourceNotice').textContent = typeof sourceError === 'string' ? sourceError : '部分订阅读取失败，请稍后刷新。';
  if ($('#networkNotice')) $('#networkNotice').textContent = state.network.warning;
  renderSelection();
  $('#testSelected').disabled ||= busy;
  renderSubscriptionControls();
  renderCleanupButton();
  renderFactoryStatus();
  renderEgressStatus();
}

function renderSubscriptionControls() {
  const busy = state.importing || Boolean(state.removingSubscription) || state.testing || Boolean(state.status?.customRefreshing);
  $('#subscriptionInput').disabled = busy;
  $('#subscriptionName').disabled = busy;
  $('#importSubscription').disabled = busy;
  $('#importSubscription').textContent = state.importing ? '正在导入…' : '导入订阅';
  $('#subscriptionForm').setAttribute('aria-busy', String(state.importing));
  $('#subscriptionError').hidden = !state.subscriptionError;
  $('#subscriptionError').textContent = state.subscriptionError;
  document.querySelectorAll('[data-remove-subscription]').forEach(button => {
    button.disabled = busy;
    button.textContent = state.removingSubscription === button.dataset.removeSubscription ? '移除中…' : '移除';
  });
}

function renderSubscriptions() {
  const list = $('#subscriptionList');
  list.replaceChildren();
  if (!state.subscriptions.length) {
    const empty = document.createElement('p');
    empty.className = 'subscription-list-empty';
    empty.textContent = state.subscriptionsLoading ? '正在读取已保存的订阅…' : '还没有自定义订阅';
    list.append(empty);
  }
  for (const subscription of state.subscriptions) {
    const item = document.createElement('div');
    item.className = 'subscription-item';
    const description = document.createElement('div');
    description.className = 'subscription-description';
    const name = document.createElement('strong');
    name.textContent = subscription.name || '未命名订阅';
    const detail = document.createElement('span');
    detail.textContent = `${Number(subscription.nodeCount || 0).toLocaleString('zh-CN')} 个节点 · ${subscription.url ? '订阅地址' : '粘贴内容'} · 更新 ${formatTime(subscription.lastRefresh)}`;
    description.append(name, detail);
    if (subscription.error) {
      const error = document.createElement('span');
      error.className = 'subscription-item-error';
      error.textContent = `刷新失败，保留上次节点：${subscription.error}`;
      description.append(error);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-quiet';
    remove.dataset.removeSubscription = subscription.id;
    remove.setAttribute('aria-label', `移除订阅 ${subscription.name || '未命名订阅'}`);
    remove.textContent = '移除';
    item.append(description, remove);
    list.append(item);
  }
  renderSubscriptionControls();
}

async function loadSubscriptions() {
  const currentId = ++subscriptionsRequestId;
  state.subscriptionsLoading = true;
  renderSubscriptions();
  try {
    const response = await request('/api/subscriptions');
    const data = await response.json();
    if (currentId !== subscriptionsRequestId) return;
    state.subscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
  } catch (error) {
    if (currentId !== subscriptionsRequestId) return;
    state.subscriptionError = `读取订阅失败：${error.message}`;
  } finally {
    if (currentId === subscriptionsRequestId) {
      state.subscriptionsLoading = false;
      renderSubscriptions();
      renderStatus();
    }
  }
}

function renderNetwork() {
  const network = state.network;
  if (!network) return;
  const select = $('#networkInterface');
  const interfaces = Array.isArray(network.interfaces) ? network.interfaces.filter(item => !item.internal).sort((a, b) => Number(Boolean(b.physical)) - Number(Boolean(a.physical))) : [];
  select.replaceChildren(new Option('系统默认', ''), ...interfaces.map(item => new Option(`${item.name} · ${item.address}${item.physical === false ? ' · 虚拟' : ''}`, item.name)));
  select.value = network.selectedInterface || '';
  $('#networkIp').textContent = `出口 IP：${network.directIp || '--'}`;
  $('#networkNote').textContent = network.selectedInterface ? '已指定网卡' : '使用系统路由';
  renderStatus();
}

async function loadNodes() {
  const currentId = ++requestId;
  try {
    const response = await request(`/api/nodes?scope=${state.scope}`);
    const data = await response.json();
    if (currentId !== requestId) return;
    state.nodes = (Array.isArray(data.nodes) ? data.nodes : []).filter(node => !state.removedNodeIds[state.scope].has(node.id)).map(normalizeNode);
    const ids = new Set(state.nodes.map(node => node.id));
    for (const id of state.selectedIds) if (!ids.has(id)) state.selectedIds.delete(id);
    for (const node of state.nodes) node.selected = state.selectedIds.has(node.id);
    state.updatedAt = data.updatedAt;
    state.sourceCount = data.sourceCount || 0;
    if (typeof data.legacyLoading === 'boolean') state.legacyLoading = data.legacyLoading;
    state.loading = false;
    renderFilterOptions();
    applyFilters();
    renderMetrics();
    renderStatus();
  } catch (error) {
    if (currentId !== requestId) return;
    state.loading = false;
    $('#tableEmpty').hidden = false;
    $('#emptyTitle').textContent = '读取节点失败';
    $('#emptyDescription').textContent = error.message;
    showToast(`读取节点失败：${error.message}`, true);
  }
}

async function loadStatus() {
  try {
    const response = await request('/api/status');
    state.status = await response.json();
    state.refreshing = Boolean(state.scope === 'custom' ? state.status.customRefreshing : state.status.refreshing);
    renderStatus();
  } catch {
    $('#syncStatus').classList.add('is-error');
    $('#syncText').textContent = '服务未连接';
  }
}

async function loadNetwork() {
  try {
    const response = await request('/api/network');
    state.network = await response.json();
    renderNetwork();
  } catch {
    $('#networkNote').textContent = '测速出口不可用';
  }
}

async function copyLinks(nodes) {
  const links = nodes.map(node => node.link).filter(Boolean);
  if (links.length === 0) return showToast('这些节点请使用 Clash YAML 导出', true);
  try {
    await navigator.clipboard.writeText(links.join('\n'));
    showToast(`已复制 ${links.length.toLocaleString('zh-CN')} 条节点链接${links.length < nodes.length ? `，其余 ${nodes.length - links.length} 条请使用 Clash YAML 导出` : ''}`);
  } catch {
    showToast('复制失败，请检查浏览器剪贴板权限', true);
  }
}

function selectedNodes() {
  return state.nodes.filter(node => state.selectedIds.has(node.id));
}

async function runTest(nodes) {
  if (nodes.length === 0) return;
  try {
    const response = await request('/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: nodes.map(node => node.id), scope: state.scope, target: 'all', mode: state.mode })
    });
    const data = await response.json().catch(() => ({}));
    showToast(data.message || `已开始测速 ${nodes.length.toLocaleString('zh-CN')} 条节点`);
    await loadStatus();
  } catch (error) {
    showToast(`测速失败：${error.message}`, true);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function exportNodes(format, copy = false, ids = null) {
  const nodes = ids ? state.nodes.filter(node => ids.includes(node.id)) : $('#exportRange').value === 'selected' ? selectedNodes() : state.filtered;
  if (!nodes.length) return showToast('当前没有可导出的节点', true);
  state.exporting = true;
  $('#exportButton').disabled = true;
  $('#exportSelected').disabled = true;
  $('#exportDialogConfirm').disabled = true;
  try {
    const response = await request('/api/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format, ids: nodes.map(node => node.id), scope: state.scope })
    });
    if (copy) {
      await navigator.clipboard.writeText(await response.text());
    } else {
      const blob = await response.blob();
      const extension = format === 'clash' ? 'yaml' : 'txt';
      downloadBlob(blob, `vpn-nodes-${format}-${new Date().toISOString().slice(0, 10)}.${extension}`);
    }
    const omitted = Number(response.headers.get('X-Export-Omitted') || 0);
    const verb = copy ? '已复制' : '已导出';
    const hint = format === 'clash'
      ? '格式不兼容'
      : format === 'proxy' ? '不是 socks5/http 代理节点' : '请使用 Clash YAML 导出';
    showToast(omitted ? `${verb} ${nodes.length - omitted} 条，${omitted} 条${hint}` : `${verb} ${nodes.length.toLocaleString('zh-CN')} 条节点`);
  } catch (error) {
    showToast(`${copy ? '复制' : '导出'}失败：${error.message}`, true);
  } finally {
    state.exporting = false;
    $('#exportButton').disabled = state.filtered.length === 0;
    $('#exportDialogConfirm').disabled = false;
    renderSelection();
  }
}

function openExportDialog() {
  if ($('#exportSelected').disabled) return;
  closeExportMenu();
  $('#exportDialog').hidden = false;
  $('#exportDialogConfirm').focus();
}

function closeExportDialog() {
  $('#exportDialog').hidden = true;
}

function updateSort() {
  if (!table) return;
  table.updateSortState({ field: state.sortField, order: state.sortOrder }, true);
}

function closeExportMenu() {
  $('#exportMenu').hidden = true;
  $('#exportButton').setAttribute('aria-expanded', 'false');
}

document.querySelectorAll('[data-scope]').forEach(button => button.addEventListener('click', () => {
  if (state.scope === button.dataset.scope) return;
  clearTimeout(searchTimer);
  state.scope = button.dataset.scope;
  state.refreshing = Boolean(state.scope === 'custom' ? state.status?.customRefreshing : state.status?.refreshing);
  state.selectedIds.clear();
  state.nodes = [];
  state.query = '';
  state.protocol = 'all';
  state.country = 'all';
  state.result = 'all';
  state.updatedAt = null;
  state.sourceCount = 0;
  $('#searchInput').value = '';
  $('#resultFilter').value = 'all';
  $('#subscriptionPanel').hidden = state.scope !== 'custom';
  closeExportMenu();
  document.querySelectorAll('[data-scope]').forEach(item => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  state.loading = true;
  renderFilterOptions();
  applyFilters();
  renderMetrics();
  renderStatus();
  loadNodes();
  if (state.scope === 'custom') loadSubscriptions();
}));
document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
  state.mode = button.dataset.mode;
  document.querySelectorAll('[data-mode]').forEach(item => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
}));

$('#searchInput').addEventListener('input', event => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = event.target.value;
    applyFilters();
  }, 160);
});
$('#protocolFilter').addEventListener('change', event => { state.protocol = event.target.value; applyFilters(); });
$('#countryFilter').addEventListener('change', event => { state.country = event.target.value; applyFilters(); });
$('#resultFilter').addEventListener('change', event => { state.result = event.target.value; applyFilters(); });
$('#sortField').addEventListener('change', event => { state.sortField = event.target.value; updateSort(); });
$('#sortOrder').addEventListener('change', event => { state.sortOrder = event.target.value; updateSort(); });

$('#selectAll').addEventListener('change', event => {
  for (const node of state.filtered) {
    node.selected = event.target.checked;
    if (event.target.checked) state.selectedIds.add(node.id);
    else state.selectedIds.delete(node.id);
  }
  table.setRecords(state.filtered, { sortState: { field: state.sortField, order: state.sortOrder } });
  renderSelection();
});
$('#clearSelection').addEventListener('click', () => {
  state.selectedIds.clear();
  for (const node of state.nodes) node.selected = false;
  table.setRecords(state.filtered, { sortState: { field: state.sortField, order: state.sortOrder } });
  renderSelection();
});
$('#themeToggle').addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));
$('#exportSelected').addEventListener('click', openExportDialog);
$('#exportDialogClose').addEventListener('click', closeExportDialog);
$('#exportDialogCancel').addEventListener('click', closeExportDialog);
$('#exportDialog').addEventListener('click', event => {
  if (event.target === $('#exportDialog')) closeExportDialog();
});
$('#exportDialogConfirm').addEventListener('click', async () => {
  const format = document.querySelector('input[name="exportFormat"]:checked')?.value || 'links';
  const ids = [...state.selectedIds];
  closeExportDialog();
  await exportNodes(format, false, ids);
});
$('#copySelected').addEventListener('click', () => copyLinks(selectedNodes()));
$('#copyFiltered').addEventListener('click', () => copyLinks(state.filtered));
$('#testSelected').addEventListener('click', () => runTest(selectedNodes()));
$('#testFiltered').addEventListener('click', () => runTest(state.filtered));
$('#keepAvailable').addEventListener('click', keepAvailableNodes);
$('#poolRefresh').addEventListener('click', async () => {
  const button = $('#poolRefresh');
  button.disabled = true;
  try {
    const result = await (await request('/api/pool/refresh', { method: 'POST' })).json();
    await loadPoolStatus();
    if (state.scope === 'pool') await loadNodes();
    showToast(result.message || 'VPN 池已更新');
  } catch (error) {
    showToast(error.message || '更新 VPN 池失败', true);
  } finally {
    button.disabled = false;
  }
});
$('#autoCleanup').addEventListener('change', event => {
  state.autoCleanup = event.target.checked;
  localStorage.setItem('autoCleanup', state.autoCleanup ? '1' : '0');
});
$('#factoryToggle').addEventListener('change', async event => {
  const enabled = event.target.checked;
  try {
    state.factory = await (await request('/api/factory/enabled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    })).json();
    showToast(enabled ? '已开启自动填充' : '已暂停自动填充');
  } catch (error) {
    event.target.checked = !enabled;
    showToast(`切换失败：${error.message}`, true);
  }
  renderFactoryStatus();
});
$('#libraryRefresh').addEventListener('click', refreshIpLibrary);
$('#factoryRun').addEventListener('click', runFactoryNow);
$('#copyProxyIps').addEventListener('click', copyProxyIps);
$('#factoryPurge').addEventListener('click', purgeFactoryNodes);
$('#egressStart').addEventListener('click', startEgress);
$('#egressStop').addEventListener('click', stopEgress);
$('#copyEgressSocks').addEventListener('click', () => copyEgressAddress('socks'));
$('#copyEgressHttp').addEventListener('click', () => copyEgressAddress('http'));
$('#copyEgressSubscription').addEventListener('click', copyEgressSubscription);
$('#copySubscriptionUrl').addEventListener('click', async () => {
  if (!state.subscriptionUrl) return;
  try {
    await navigator.clipboard.writeText(state.subscriptionUrl);
    showToast('订阅地址已复制，可直接添加到 v2rayN');
  } catch {
    showToast('复制失败，请手动选择地址', true);
  }
});

$('#subscriptionForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.importing || state.removingSubscription || state.testing || state.status?.customRefreshing) return;
  const input = $('#subscriptionInput').value.trim();
  if (!input) {
    state.subscriptionError = '请输入订阅地址或订阅内容';
    renderSubscriptionControls();
    $('#subscriptionInput').focus();
    return;
  }
  state.subscriptionError = '';
  state.importing = true;
  renderStatus();
  try {
    const response = await request('/api/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('#subscriptionName').value.trim(), input })
    });
    const data = await response.json();
    $('#subscriptionInput').value = '';
    $('#subscriptionName').value = '';
    await loadSubscriptions();
    if (state.scope === 'custom') await loadNodes();
    await loadStatus();
    showToast(`已导入 ${Number(data.subscription?.nodeCount || 0).toLocaleString('zh-CN')} 个节点，可在下方开始测速`);
  } catch (error) {
    state.subscriptionError = `导入失败：${error.message}`;
  } finally {
    state.importing = false;
    renderStatus();
  }
});

$('#subscriptionList').addEventListener('click', async event => {
  const button = event.target.closest('[data-remove-subscription]');
  if (!button || button.disabled) return;
  const id = button.dataset.removeSubscription;
  state.removingSubscription = id;
  state.subscriptionError = '';
  renderStatus();
  try {
    await request(`/api/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadSubscriptions();
    if (state.scope === 'custom') await loadNodes();
    await loadStatus();
    showToast('已移除订阅');
  } catch (error) {
    state.subscriptionError = `移除失败：${error.message}`;
  } finally {
    state.removingSubscription = null;
    renderStatus();
  }
});

$('#refreshButton').addEventListener('click', async () => {
  const scope = state.scope;
  state.refreshing = true;
  renderStatus();
  try {
    await request('/api/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope })
    });
    for (const affectedScope of scope === 'custom' ? ['custom'] : ['active', 'all']) state.removedNodeIds[affectedScope].clear();
    await loadStatus();
    if (scope === state.scope && !state.refreshing) {
      await loadNodes();
      if (scope === 'custom') await loadSubscriptions();
    }
    showToast('已开始刷新订阅');
  } catch (error) {
    if (scope === state.scope) state.refreshing = false;
    showToast(`刷新失败：${error.message}`, true);
    renderStatus();
  }
});

$('#networkInterface').addEventListener('change', async event => {
  const select = event.target;
  select.disabled = true;
  try {
    const response = await request('/api/network', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interfaceName: select.value || null })
    });
    state.network = await response.json();
    renderNetwork();
    showToast('测速出口已更新');
  } catch (error) {
    showToast(`切换测速出口失败：${error.message}`, true);
    await loadNetwork();
  } finally {
    select.disabled = false;
  }
});

$('#exportButton').addEventListener('click', () => {
  const menu = $('#exportMenu');
  menu.hidden = !menu.hidden;
  $('#exportButton').setAttribute('aria-expanded', String(!menu.hidden));
});
$('#exportMenu').addEventListener('click', event => {
  const button = event.target.closest('[data-export], [data-copy-export]');
  if (!button) return;
  closeExportMenu();
  exportNodes(button.dataset.export || button.dataset.copyExport, Boolean(button.dataset.copyExport));
});
document.addEventListener('click', event => {
  if (!$('#exportWrap').contains(event.target)) closeExportMenu();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeExportMenu();
    closeExportDialog();
  }
});

applyTheme(state.theme, false);
makeTable();
$('#autoCleanup').checked = state.autoCleanup;
applyFilters();
Promise.all([loadNodes(), loadStatus(), loadNetwork(), loadSubscriptionUrl(), loadPoolStatus(), loadFactoryStatus(), loadEgressStatus()]);
setInterval(async () => {
  if (pollBusy || document.visibilityState === 'hidden') return;
  pollBusy = true;
  try {
    const scope = state.scope;
    const wasTesting = state.testing;
    const wasRefreshing = state.refreshing;
    const previousVersion = state.status?.version;
    await loadStatus();
    void loadPoolStatus();
    void loadFactoryStatus();
    void loadEgressStatus();
    if (scope !== state.scope) return;
    if (wasTesting || state.testing || wasRefreshing && !state.refreshing || (state.scope === 'all' && state.legacyLoading) || previousVersion !== state.status?.version) await loadNodes();
    if (wasTesting && !state.testing && state.autoCleanup && !state.cleaning) {
      void cleanupFailedNodes(false).then(result => {
        if (result?.removed) showToast(`已自动清理 ${Number(result.removed).toLocaleString('zh-CN')} 条失败节点`);
      });
    }
    if (wasRefreshing && !state.refreshing) {
      if (scope === 'custom') await loadSubscriptions();
      showToast('订阅已刷新');
    }
  } finally {
    pollBusy = false;
  }
}, 3000);
