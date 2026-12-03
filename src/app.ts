import './style.css';
import Chart from 'chart.js/auto';

export interface Product {
  id: string;
  name: string;
  code: string;
  cost?: number; // presente só na fonte do lojista (o JSON público não traz)
  price: number;
  price_max?: number;
  highlights: string[];
  tags: string[];
  enabled?: boolean;
  image?: string;
  sourceUrl?: string;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  products: Product[];
}

export interface Store {
  name: string;
  city: string;
  delivery: string;
  warranty: string;
  payment: string;
  whatsapp: string;
  supplier?: string;
  minOrder?: number;
}

export interface CatalogData {
  store: Store;
  categories: Category[];
}

export type Perfil = 'cliente' | 'lojista' | 'prestador';

// Injetado por initApp() — placeholder vazio até o entry fornecer os dados
// �� Role detection (RBAC) ��
async function fetchUserRole(): Promise<void> {
  try {
    const res = await fetch('/api/me');
    if (res.ok) {
      const data = await res.json();
      userRole = data.role === 'prestador' ? 'prestador' : 'lojista';
      perfil = (data.role === 'prestador' || data.role === 'lojista' || data.role === 'cliente')
        ? data.role as Perfil
        : 'lojista';
      if (perfil === 'prestador') {
        const lojistaOnlyTabs = new Set(['catalog', 'table', 'engajamento']);
        if (lojistaOnlyTabs.has(activeTab)) activeTab = 'gestao';
      }
      renderApp(); // re-renderiza após detectar o papel
    } else {
      // 401/unauthenticated — resetar perfil
      userRole = 'lojista';
      perfil = 'cliente';
      renderApp();
    }
  } catch {
    userRole = 'lojista';
    perfil = 'cliente';
    renderApp();
  }
}
const isPrestador = () => userRole === 'prestador';

let catalog: CatalogData = {
  store: { name: '', city: '', delivery: '', warranty: '', payment: '', whatsapp: '' },
  categories: [],
};
let perfil: Perfil = 'cliente';
let firstRender = true;
fetchUserRole();

// Produtos já visualizados em detalhe nesta sessão (evita eventos "view" duplicados)
const viewedDetailProducts = new Set<string>();
// Produtos já contabilizados como impressão nesta sessão
const impressedProducts = new Set<string>();

// Drawer de detalhes do produto
let detailProductId: string | null = null;
let detailOpen = false;

// Modal de Produto (criar/editar)
let productModalOpen = false;
let productModalTab: 'geral' | 'comercial' | 'estoque' | 'midia' = 'geral';
let productModalEditingId: string | null = null;
let productModalData: any = {};

// Info Modals (Entrega, Garantia, Pagamento)
let infoModalOpen: 'entrega' | 'garantia' | 'pagamento' | null = null;
let productToggleConfirm: { id: string; isActive: boolean; name: string } | null = null;
let clearCartConfirmOpen = false;
let operationSuccess: { tone: 'success' | 'warning'; title: string; subtitle: string; message: string } | null = null;
let historyLojista: any[] = [];
let historyPrestador: any[] = [];
let historyLoadedOnce = false;

// DataTable (Vitrine lojista)
let catalogDtSortCol: string = 'name';
let catalogDtSortDir: 'asc' | 'desc' = 'asc';
let catalogDtPage = 1;
const CATALOG_DT_PAGE_SIZE = 20;
let catalogDtSearch = '';
let catalogDtCategory = 'all';
let catalogDtStatus = 'all';
let activeTab = 'catalog';
let showCostMargins = false;
let userRole: 'lojista' | 'prestador' = 'lojista';

// Products are shown only when explicitly enabled (enabled !== false)
function isEnabled(p: Product): boolean {
  return p.enabled !== false;
}

function brl(value?: number | null): string {
  if (value === null || value === undefined) return '—';
  return 'R$ ' + Number(value).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Engajamento de produtos ──
let engagementSessionId: string;

function getEngagementSessionId(): string {
  if (!engagementSessionId) {
    engagementSessionId = localStorage.getItem('eng-session-v1') || crypto.randomUUID();
    localStorage.setItem('eng-session-v1', engagementSessionId);
  }
  return engagementSessionId;
}

async function trackEvent(productId: string, eventType: 'view' | 'impression' | 'whatsapp_click' | 'cart_add' | 'cart_remove' | 'order_wa'): Promise<void> {
  try {
    const res = await fetch('/api/engagement', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product_id: productId,
        event_type: eventType,
        session_id: getEngagementSessionId(),
      }),
    });
    if (!res.ok) {
      console.warn(`[Engajamento] Falha ao rastrear ${eventType} para ${productId}: HTTP ${res.status}`);
    } else {
      console.log(`[Engajamento] Evento rastreado: ${eventType} - ${productId}`);
    }
  } catch (err) {
    console.error(`[Engajamento] Erro de rede ao rastrear ${eventType} para ${productId}:`, err);
    // Silencioso — não quebra a UX se o endpoint estiver indisponível
  }
}

function showToast(message: string) {
  const existing = document.getElementById('toast-notification');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id = 'toast-notification';
  toast.className =
    'fixed bottom-6 right-6 z-50 flex items-center gap-2 bg-zinc-900 text-white px-4 py-2.5 rounded-lg shadow-xl text-sm font-medium transition-all animate-fade-in border border-zinc-700 print:hidden';
  toast.innerHTML = `<span>✓</span><span>${escapeHtml(message)}</span>`;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 2200);
}

// ── Info Modals (Entrega, Garantia, Pagamento) ─────────────────────────────────
interface InfoModalConfig {
  id: 'entrega' | 'garantia' | 'pagamento';
  icon: string;
  title: string;
  content: string;
}

function getInfoModalConfig(id: 'entrega' | 'garantia' | 'pagamento'): InfoModalConfig {
  const store = catalog.store || {};
  const configs: Record<string, InfoModalConfig> = {
    entrega: {
      id: 'entrega',
      icon: '🚚',
      title: 'Entrega & Retirada',
      content: store.delivery || 'Entrega via motoboy (taxa a combinar/consultar) • Retirada em loja: a partir de 24h após confirmação do pagamento (dias úteis; não conta sábados e domingos), com teste e embalagem — valor/condições sob consulta.',
    },
    garantia: {
      id: 'garantia',
      icon: '✅',
      title: 'Garantia & Trocas',
      content: store.warranty || 'Defeitos conforme CDC (Lei 8.078/90). Trocas conforme política da loja: até 7 dias para arrependimento (art. 49 CDC); defeitos 30 dias (art. 26 CDC). Produtos de beleza/perfumaria: apenas lacrados.',
    },
    pagamento: {
      id: 'pagamento',
      icon: '💳',
      title: 'Formas de Pagamento',
      content: store.payment || 'PIX na plataforma | Dinheiro/cartão apenas in loco mediante acordo prévio.',
    },
  };
  return configs[id];
}

function renderInfoModal(): string {
  if (!infoModalOpen) return '';
  const config = getInfoModalConfig(infoModalOpen);

  return `
    <div
      class="info-modal-overlay fixed inset-0 bg-black/40 z-50 backdrop-blur-sm animate-info-fade-in"
      data-close-info-modal
      role="dialog"
      aria-modal="true"
      aria-labelledby="info-modal-title"
    >
      <div class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md mx-4 z-51">
        <div class="bg-white rounded-2xl shadow-2xl overflow-hidden border border-zinc-100 animate-info-slide-up">
          <!-- Header -->
          <div class="flex items-center gap-3 px-5 py-4 border-b border-zinc-100 bg-gradient-to-r from-zinc-50 to-white">
            <div class="flex items-center justify-center w-11 h-11 rounded-xl bg-emerald-50 text-emerald-600 shadow-sm">
              <span class="text-xl">${config.icon}</span>
            </div>
            <div>
              <h3 id="info-modal-title" class="text-lg font-bold text-zinc-900">${config.title}</h3>
              <p class="text-xs text-zinc-500 font-medium">Informações da loja</p>
            </div>
          </div>

          <!-- Content -->
          <div class="p-5">
            <p class="text-zinc-700 text-sm leading-relaxed whitespace-pre-wrap">${escapeHtml(config.content)}</p>
          </div>

          <!-- Footer Actions -->
          <div class="px-5 py-4 border-t border-zinc-100 bg-zinc-50/50 flex items-center justify-end gap-2">
            <button
              type="button"
              data-close-info-modal
              class="flex-1 sm:flex-none px-4 py-2.5 text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition-colors"
            >
              Entendi
            </button>
            <button
              type="button"
              data-close-info-modal
              class="flex-1 sm:flex-none px-4 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors shadow-sm"
            >
              Fechar
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function openInfoModal(id: 'entrega' | 'garantia' | 'pagamento'): void {
  infoModalOpen = id;
  renderApp();
}

function closeInfoModal(): void {
  infoModalOpen = null;
  renderApp();
}

function openOperationSuccess(payload: { tone: 'success' | 'warning'; title: string; subtitle: string; message: string }): void {
  operationSuccess = payload;
  renderApp();
}

function closeOperationSuccess(): void {
  operationSuccess = null;
  renderApp();
}

// Funções de Histórico de Publicação
async function loadPublicationHistory(opts: { reRender?: boolean } = {}): Promise<void> {
  const reRender = opts.reRender !== false;
  try {
    // Busca histórico para lojista (apenas suas solicitações)
    const resLojista = await fetch('/api/publication-history?profile=lojista', {
      headers: { 'Content-Type': 'application/json' },
    });
    const dataLojista = await resLojista.json().catch(() => ({}));
    if (dataLojista.success) {
      historyLojista = dataLojista.historico || [];
    } else if (resLojista.status === 500) {
      console.error('[Publication] /api/publication-history (lojista) falhou:', dataLojista.error);
    }

    // Busca histórico para prestador (todas as solicitações)
    const resPrestador = await fetch('/api/publication-history?profile=prestador', {
      headers: { 'Content-Type': 'application/json' },
    });
    const dataPrestador = await resPrestador.json().catch(() => ({}));
    if (dataPrestador.success) {
      historyPrestador = dataPrestador.historico || [];
    }
  } catch (err) {
    console.error('[Publication] Erro ao carregar histórico:', err);
    showToast('Falha ao carregar histórico de publicação.');
  } finally {
    historyLoadedOnce = true;
    // Re-renderiza para exibir os dados do histórico recém-carregados
    if (reRender) renderApp();
  }
}

function renderOperationSuccessModal(): string {
  if (!operationSuccess) return '';
  const { tone, title, subtitle, message } = operationSuccess;
  const isSuccess = tone === 'success';
  const icon = isSuccess ? '✅' : '⚠️';
  const iconClass = isSuccess ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600';
  const buttonClass = isSuccess ? 'bg-[#0a8754] hover:bg-emerald-700' : 'bg-amber-500 hover:bg-amber-600';

  return `
    <div
      class="info-modal-overlay fixed inset-0 bg-black/40 z-50 backdrop-blur-sm animate-info-fade-in"
      data-close-operation-success
      role="dialog"
      aria-modal="true"
      aria-labelledby="operation-success-title"
    >
      <div class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md mx-4 z-51">
        <div class="bg-white rounded-2xl shadow-2xl overflow-hidden border border-zinc-100 animate-info-slide-up">
          <!-- Header -->
          <div class="flex items-center gap-3 px-5 py-4 border-b border-zinc-100 bg-gradient-to-r from-zinc-50 to-white">
            <div class="flex items-center justify-center w-11 h-11 rounded-xl ${iconClass} shadow-sm">
              <span class="text-xl">${icon}</span>
            </div>
            <div>
              <h3 id="operation-success-title" class="text-lg font-bold text-zinc-900">${escapeHtml(title)}</h3>
              <p class="text-xs text-zinc-500 font-medium">${escapeHtml(subtitle)}</p>
            </div>
          </div>

          <!-- Content -->
          <div class="p-5">
            <p class="text-zinc-700 text-sm leading-relaxed">${escapeHtml(message)}</p>
          </div>

          <!-- Footer -->
          <div class="px-5 py-4 border-t border-zinc-100 bg-zinc-50/50 flex items-center justify-end">
            <button
              type="button"
              data-close-operation-success
              class="w-full sm:w-auto px-5 py-2.5 text-sm font-bold text-white ${buttonClass} rounded-lg transition-colors shadow-sm"
            >
              Entendi
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function openProductToggleConfirm(id: string, isActive: boolean, name: string): void {
  productToggleConfirm = { id, isActive, name };
  renderApp();
}

function closeProductToggleConfirm(): void {
  productToggleConfirm = null;
  renderApp();
}

function renderProductToggleConfirmModal(): string {
  if (!productToggleConfirm) return '';
  const { id, isActive, name } = productToggleConfirm;
  const actionLabel = isActive ? 'Desativar' : 'Reativar';
  const actionColor = isActive ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700';
  const icon = isActive ? '⏸️' : '▶️';
  const title = isActive ? 'Desativar produto' : 'Reativar produto';
  const subtitle = isActive ? 'Remover da vitrine ativa' : 'Voltar à vitrine ativa';
  const body = isActive
    ? `Desativar "${name}"? O produto deixará de aparecer para clientes, mas permanecerá no catálogo para reativação.`
    : `Reativar "${name}"? O produto voltará a aparecer na vitrine para os clientes.`;

  return `
    <div
      class="info-modal-overlay fixed inset-0 bg-black/40 z-50 backdrop-blur-sm animate-info-fade-in"
      data-close-product-toggle-confirm
      role="dialog"
      aria-modal="true"
      aria-labelledby="product-toggle-confirm-title"
    >
      <div class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md mx-4 z-51">
        <div class="bg-white rounded-2xl shadow-2xl overflow-hidden border border-zinc-100 animate-info-slide-up">
          <!-- Header -->
          <div class="flex items-center gap-3 px-5 py-4 border-b border-zinc-100 bg-gradient-to-r from-zinc-50 to-white">
            <div class="flex items-center justify-center w-11 h-11 rounded-xl ${isActive ? 'bg-red-50 text-red-600' : 'bg-emerald-50 text-emerald-600'} shadow-sm">
              <span class="text-xl">${icon}</span>
            </div>
            <div>
              <h3 id="product-toggle-confirm-title" class="text-lg font-bold text-zinc-900">${title}</h3>
              <p class="text-xs text-zinc-500 font-medium">${subtitle}</p>
            </div>
          </div>

          <!-- Content -->
          <div class="p-5">
            <p class="text-zinc-700 text-sm leading-relaxed">${body}</p>
          </div>

          <!-- Footer Actions -->
          <div class="px-5 py-4 border-t border-zinc-100 bg-zinc-50/50 flex items-center justify-end gap-2">
            <button
              type="button"
              data-close-product-toggle-confirm
              class="flex-1 sm:flex-none px-4 py-2.5 text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-product-toggle-confirm
              data-product-toggle-id="${id}"
              class="flex-1 sm:flex-none px-4 py-2.5 text-sm font-bold text-white ${actionColor} rounded-lg transition-colors shadow-sm"
            >
              ${actionLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function openClearCartConfirm(): void {
  clearCartConfirmOpen = true;
  renderApp();
}

function closeClearCartConfirm(): void {
  clearCartConfirmOpen = false;
  renderApp();
}

function renderClearCartConfirmModal(): string {
  if (!clearCartConfirmOpen) return '';
  return `
    <div
      class="info-modal-overlay fixed inset-0 bg-black/40 z-50 backdrop-blur-sm animate-info-fade-in"
      data-close-clear-cart-confirm
      role="dialog"
      aria-modal="true"
      aria-labelledby="clear-cart-confirm-title"
    >
      <div class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md mx-4 z-51">
        <div class="bg-white rounded-2xl shadow-2xl overflow-hidden border border-zinc-100 animate-info-slide-up">
          <!-- Header -->
          <div class="flex items-center gap-3 px-5 py-4 border-b border-zinc-100 bg-gradient-to-r from-zinc-50 to-white">
            <div class="flex items-center justify-center w-11 h-11 rounded-xl bg-red-50 text-red-600 shadow-sm">
              <span class="text-xl">🗑️</span>
            </div>
            <div>
              <h3 id="clear-cart-confirm-title" class="text-lg font-bold text-zinc-900">Esvaziar carrinho</h3>
              <p class="text-xs text-zinc-500 font-medium">Remover todos os itens</p>
            </div>
          </div>

          <!-- Content -->
          <div class="p-5">
            <p class="text-zinc-700 text-sm leading-relaxed">Esvaziar o carrinho? Os itens serão removidos.</p>
          </div>

          <!-- Footer Actions -->
          <div class="px-5 py-4 border-t border-zinc-100 bg-zinc-50/50 flex items-center justify-end gap-2">
            <button
              type="button"
              data-close-clear-cart-confirm
              class="flex-1 sm:flex-none px-4 py-2.5 text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-clear-cart-confirm
              class="flex-1 sm:flex-none px-4 py-2.5 text-sm font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors shadow-sm"
            >
              Esvaziar
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}
// Generate WhatsApp link with structured order message for the clicked product
function getWhatsAppUrl(product: Product): string {
  const store = catalog.store || {};
  const waNumber = (store.whatsapp || '').replace(/\D/g, '');
  const priceRange =
    product.price_max && product.price_max > product.price
      ? ` (até ${brl(product.price_max)})`
      : '';
  const msg = encodeURIComponent(
    `Olá! Quero fazer um pedido:\n\n🛍️ Produto: ${product.name}\n📌 Código: ${product.code}\n💰 Preço: ${brl(product.price)}${priceRange}\n\nPode confirmar a disponibilidade e o prazo de entrega em Manaus?`
  );
  return `https://wa.me/${waNumber}?text=${msg}`;
}

// ── Carrinho de compras ──────────────────────────────────────────────────────

interface CartItem {
  id: string;
  qty: number;
  price: number; // snapshot do preço no momento da adição
}

interface ClientInfo {
  nome: string;
  telefone: string;
  bairro: string;
  entrega: 'motoboy' | 'retirada';
  obs: string;
  deliveryFee: number; // taxa de entrega em reais
}

const CART_KEY = 'carrinho-v1';
const CLIENT_KEY = 'dados-cliente-v1';
const DELIVERY_FEE_KEY = 'delivery-fee-v1';
const SEQ_KEY = 'pedido-seq-v1';
const ORDER_KEY = 'pedido-atual-v1';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // localStorage indisponível — estado permanece só em memória
  }
}

const loadedCart = loadJson<CartItem[]>(CART_KEY, []);
let cart: CartItem[] = Array.isArray(loadedCart)
  ? loadedCart.filter(
      (it) =>
        it &&
        typeof it.id === 'string' &&
        typeof it.qty === 'number' &&
        typeof it.price === 'number'
    )
  : [];
const asStr = (v: unknown): string => (typeof v === 'string' ? v : '');
const loadedClient = loadJson<Record<string, unknown>>(CLIENT_KEY, {});
let clientInfo: ClientInfo = {
  nome: asStr(loadedClient.nome),
  telefone: asStr(loadedClient.telefone),
  bairro: asStr(loadedClient.bairro),
  entrega: loadedClient.entrega === 'retirada' ? 'retirada' : 'motoboy',
  obs: asStr(loadedClient.obs),
  deliveryFee: Number.isFinite(Number(loadedClient.deliveryFee)) ? Number(loadedClient.deliveryFee) : 0,
};
const loadedSeq = loadJson<number>(SEQ_KEY, 0);
let orderSeq: number = Number.isFinite(loadedSeq) ? loadedSeq : 0;
const loadedOrder = loadJson<number | null>(ORDER_KEY, null);
let currentOrder: number | null =
  typeof loadedOrder === 'number' && Number.isFinite(loadedOrder) ? loadedOrder : null;
let cartOpen = false;

// Carrinho vazio não mantém número de pedido
if (cart.length === 0 && currentOrder !== null) {
  currentOrder = null;
  saveJson(ORDER_KEY, null);
}

function findProduct(id: string): { category: Category; product: Product } | undefined {
  for (const cat of catalog.categories) {
    const p = cat.products.find((x) => x.id === id);
    if (p) return { category: cat, product: p };
  }
  return undefined;
}

function cartCount(): number {
  return cart.reduce((acc, it) => acc + it.qty, 0);
}

function cartSubtotal(): number {
  return cart.reduce((acc, it) => acc + it.price * it.qty, 0);
}

function formatOrderNo(): string {
  return currentOrder !== null ? `#${String(currentOrder).padStart(4, '0')}` : '—';
}

function persistCart(): void {
  saveJson(CART_KEY, cart);
}

function assignOrderNumber(): void {
  if (currentOrder !== null) return;
  orderSeq += 1;
  currentOrder = orderSeq;
  saveJson(SEQ_KEY, orderSeq);
  saveJson(ORDER_KEY, currentOrder);
}

function releaseOrderNumber(): void {
  if (currentOrder === null) return;
  currentOrder = null;
  saveJson(ORDER_KEY, null);
}

function addToCart(id: string): void {
  const found = findProduct(id);
  if (!found) return;
  const existing = cart.find((it) => it.id === id);
  if (existing) {
    existing.qty = Math.min(existing.qty + 1, 99);
  } else {
    if (cart.length === 0) assignOrderNumber();
    cart.push({ id, qty: 1, price: found.product.price });
    // Rastreamento: primeiro adiciono do produto no carrinho
    trackEvent(id, 'cart_add');
  }
  persistCart();
  showToast(`${found.product.name} adicionado ao carrinho!`);
  renderApp();
}

function changeCartQty(id: string, delta: number): void {
  const item = cart.find((it) => it.id === id);
  if (!item) return;
  item.qty = Math.max(1, Math.min(item.qty + delta, 99));
  persistCart();
  renderApp();
}

function removeCartItem(id: string): void {
  cart = cart.filter((it) => it.id !== id);
  if (cart.length === 0) releaseOrderNumber();
  persistCart();
  // Rastreamento: remoção do carrinho
  trackEvent(id, 'cart_remove');
  renderApp();
}

function openProductDetail(id: string): void {
  detailProductId = id;
  detailOpen = true;
  // View = abertura do detalhe (1x por produto por sessão)
  if (!viewedDetailProducts.has(id)) {
    viewedDetailProducts.add(id);
    trackEvent(id, 'view');
  }
  renderApp();
}

function closeProductDetail(): void {
  detailOpen = false;
  detailProductId = null;
  renderApp();
}

function clearCart(): void {
  cart = [];
  releaseOrderNumber();
  persistCart();
  renderApp();
}

// 559285617019 → +55 (92) 8561-7019
function formatWhatsAppNumber(digits: string): string {
  const d = (digits || '').replace(/\D/g, '');
  if (d.length < 12) return d ? `+${d}` : '';
  const country = d.slice(0, 2);
  const ddd = d.slice(2, 4);
  const rest = d.slice(4);
  const local = rest.length >= 8 ? `${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}` : rest;
  return `+${country} (${ddd}) ${local}`;
}

let totalProducts = 0;

// Chamado pelo entry (cliente ou lojista): injeta dados, define o perfil e monta a UI
export function initApp(data: CatalogData, p: Perfil): void {
  catalog = data;
  if (userRole === 'prestador' || perfil === 'prestador') {
    perfil = 'prestador';
    const lojistaOnlyTabs = new Set(['catalog', 'table', 'engajamento']);
    if (lojistaOnlyTabs.has(activeTab)) activeTab = 'gestao';
  } else {
    perfil = p;
    activeTab = perfil === 'prestador' ? 'gestao' : 'catalog';
  }
  totalProducts = catalog.categories.reduce(
    (acc, c) => acc + c.products.filter(isEnabled).length,
    0
  );
  renderApp();
}

function getFilteredProducts(): { category: Category; product: Product }[] {
  const query = catalogDtSearch.trim().toLowerCase();
  const results: { category: Category; product: Product }[] = [];

  for (const cat of catalog.categories) {
    if (catalogDtCategory !== 'all' && cat.id !== catalogDtCategory) continue;

    for (const p of cat.products) {
      if (!isEnabled(p)) continue;

      if (catalogDtStatus !== 'all' && !(p.tags || []).includes(catalogDtStatus)) {
        continue;
      }

      if (query) {
        const matchName = p.name.toLowerCase().includes(query);
        const matchCode = p.code.toLowerCase().includes(query);
        const matchHighlights = p.highlights.some((h) =>
          h.toLowerCase().includes(query)
        );
        const matchTags = (p.tags || []).some((t) =>
          t.toLowerCase().includes(query)
        );
        const matchCat = cat.name.toLowerCase().includes(query);

        if (!matchName && !matchCode && !matchHighlights && !matchTags && !matchCat) {
          continue;
        }
      }

      results.push({ category: cat, product: p });
    }
  }

  // Sort
  if (catalogDtSortCol === 'price-asc') {
    results.sort((a, b) => a.product.price - b.product.price);
  } else if (catalogDtSortCol === 'price-desc') {
    results.sort((a, b) => b.product.price - a.product.price);
  } else if (catalogDtSortCol === 'name') {
    results.sort((a, b) => a.product.name.localeCompare(b.product.name));
  } else if (catalogDtSortCol === 'margin') {
    results.sort((a, b) => {
      const costA = a.product.cost ?? 0;
      const costB = b.product.cost ?? 0;
      const marginA = costA > 0 ? (a.product.price - costA) / costA : 0;
      const marginB = costB > 0 ? (b.product.price - costB) / costB : 0;
      return marginB - marginA;
    });
  }

  return results;
}

function buildMarkdownText(): string {
  const store = catalog.store || {};
  const lines: string[] = [];
  lines.push(`# Catálogo Consolidado — ${store.name || '[Nome da Loja]'}`);
  lines.push('');
  lines.push(
    `> **Fonte custo:** ${store.supplier || 'luizeletronicos.com.br'} | **Cidade:** ${store.city || 'Manaus/AM'}`
  );
  lines.push(`> **Entrega:** ${store.delivery || ''}`);
  lines.push(`> **Garantia:** ${store.warranty || ''}`);
  lines.push(`> **Pagamento:** ${store.payment || ''}`);
  lines.push(`> **Pedido mínimo:** ${brl(store.minOrder)}`);
  lines.push('');

  let total = 0;
  const summary = [
    '| Categoria | Qtd Produtos | Faixa de Preço (venda) |',
    '|-----------|-------------|------------------------|',
  ];
  for (const cat of catalog.categories) {
    const prices = cat.products.filter(isEnabled).map((p) => p.price);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const range = min === max ? brl(min) : `${brl(min)} – ${brl(max)}`;
    summary.push(`| ${cat.icon || ''} ${cat.name} | ${cat.products.length} | ${range} |`);
    total += cat.products.length;
  }
  summary.push(`| **TOTAL** | **${total} produtos** | — |`);
  lines.push(...summary, '');

  for (const cat of catalog.categories) {
    lines.push(`## ${cat.icon || ''} ${cat.name}`.trim());
    lines.push('');
    lines.push('| Modelo | Código | Custo | Preço de Venda | Margem | Destaques |');
    lines.push('|--------|--------|-------|----------------|--------|-----------|');
    for (const p of cat.products.filter(isEnabled)) {
      const cost = p.cost ?? 0;
      const margin = cost > 0 ? Math.round(((p.price - cost) / cost) * 100) : 0;
      let priceCell = brl(p.price);
      if (p.price_max && p.price_max > p.price) priceCell += ` – ${brl(p.price_max)}`;
      const kit = (p.tags || []).includes('kit') ? ' 🎁 Kit' : '';
      lines.push(
        `| ${p.name.replace(/\|/g, '\\|')}${kit} | ${p.code.replace(/\|/g, '\\|')} | ${brl(cost)} | ${priceCell} | ${margin}% | ${p.highlights.join(', ').replace(/\|/g, '\\|')} |`
      );
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push('Gerado automaticamente a partir de `catalog-data.json`.');
  return lines.join('\n');
}

// Resumo financeiro no topo — exclusivo do perfil lojista
function renderFinanceSummary(): string {
  let totalCost = 0;
  let totalPrice = 0;
  for (const cat of catalog.categories) {
    for (const p of cat.products.filter(isEnabled)) {
      totalCost += p.cost ?? 0;
      totalPrice += p.price;
    }
  }
  const profit = totalPrice - totalCost;
  const avgMargin = totalCost > 0 ? Math.round(((totalPrice - totalCost) / totalCost) * 100) : 0;

  const card = (label: string, value: string, tone: string) => `
    <div class="bg-white p-3.5 rounded-xl border border-zinc-200 shadow-xs">
      <span class="text-[11px] text-zinc-400 uppercase font-semibold">${label}</span>
      <p class="text-xl font-black ${tone} mt-1">${value}</p>
    </div>`;

  return `
    <div class="max-w-6xl mx-auto px-4 pt-4 print:hidden">
      <div class="flex items-center gap-2 mb-2">
        <span class="text-[11px] font-black uppercase text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">📈 Resumo financeiro</span>
      </div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
        ${card('Custo Total (1un)', brl(totalCost), 'text-zinc-900')}
        ${card('Venda Total (1un)', brl(totalPrice), 'text-emerald-700')}
        ${card('Lucro Potencial', brl(profit), 'text-indigo-700')}
        ${card('Margem Média', avgMargin + '%', 'text-amber-600')}
      </div>
    </div>
  `;
}

function renderApp() {
  const app = document.querySelector<HTMLDivElement>('#app')!;
  const store = catalog.store || {};
  const filtered = getFilteredProducts();

  // Revealed orquestrado apenas no primeiro render (busca re-renderiza a cada tecla)
  const revealAttr = firstRender ? ' data-reveal' : '';
  firstRender = false;

  // Preserva a rolagem dos drawers entre re-renders
  const prevDrawerBody = document.getElementById('cart-drawer-body');
  const drawerScroll = prevDrawerBody ? prevDrawerBody.scrollTop : 0;
  const prevDetailBody = document.getElementById('product-detail-body');
  const detailScroll = prevDetailBody ? prevDetailBody.scrollTop : 0;

  const cartQty = cartCount();

  app.innerHTML = `
    <!-- Header -->
    <header class="site-header text-white shadow-md print:hidden"${revealAttr}>
      <div class="max-w-6xl mx-auto px-4 py-7 relative z-[1]">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div class="inline-flex items-center gap-2 bg-black/25 border border-white/15 text-white font-mono text-[11px] tracking-wider px-2.5 py-1 rounded mb-3">
              <span class="led" aria-hidden="true"></span>
              <span>📍 ${escapeHtml(store.city || 'Manaus/AM')}</span>
              <span class="opacity-50">/</span>
              <span>${totalProducts} produtos</span>
            </div>
            <h1 class="display-text text-3xl md:text-4xl flex items-center gap-3">
              <img src="images/Loja_img.png" alt="Logo da loja" class="w-9 h-9 rounded-full object-cover ring-2 ring-white/50 shadow-lg" onerror="this.remove()" />
              <span>${escapeHtml(store.name || 'Catálogo de Eletrônicos')}</span>
            </h1>
            <p class="text-white/90 text-sm mt-2 max-w-xl leading-relaxed">
              Catálogo centralizado com estoque, especificações, preços de atacado e venda local em Manaus.
            </p>
          </div>

          <div class="flex flex-col md:flex-row md:items-center justify-end gap-2 ml-auto">
            ${perfil === 'lojista'
              ? `
            <div class="inline-flex items-center gap-2" role="segmented-control" data-perfil="lojista">
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'catalog' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="catalog" data-perfil="lojista">
                🛍️ Vitrine
              </button>
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'table' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="table" data-perfil="lojista">
                📊 Tabela &amp; Margens
              </button>
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'engagement' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="engagement" data-perfil="lojista">
                📈 Engajamento
              </button>
            <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'historico' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="historico" data-perfil="lojista">
                📜 Histórico
              </button>
            </div>
            <button id="toggle-margins-btn"
                    class="inline-flex items-center justify-center gap-2 bg-white text-[#0a8754] hover:bg-emerald-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap">
              ${showCostMargins ? '👁️ Ocultar Custos/Margens' : '📈 Exibir Custos/Margens'}
            </button>
<span class="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold border border-emerald-200 shadow-sm">
              👤 Lojista
            </span>
            <button id="logout-btn"
                    class="inline-flex items-center justify-center gap-2 bg-white text-red-600 hover:bg-red-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap">
              🔒 Sair
            </button>`
               : perfil === 'prestador'
               ? `
            <div class="inline-flex items-center gap-2" role="segmented-control" data-perfil="prestador">
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'gestao' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="gestao" data-perfil="prestador">
                📦 Gestão
              </button>
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'sync' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="sync" data-perfil="prestador">
                📱 Sync WB
              </button>
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'relatorios' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="relatorios" data-perfil="prestador">
                📊 Relatórios
              </button>
              <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'solicitacoes' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="solicitacoes" data-perfil="prestador">
                📋 Solicitações
              </button>
            <button type="button"
                      class="nav-tab inline-flex items-center justify-center gap-2 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap ${activeTab === 'historico' ? 'bg-[#0a8754] text-white shadow-sm' : 'bg-white text-[#0a8754] hover:bg-emerald-50'}" data-tab="historico" data-perfil="prestador">
                📜 Histórico
              </button>
            </div>
            <span class="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 text-amber-900 text-[10px] font-bold border border-amber-200 shadow-sm">
              👤 Prestador
            </span>
            <button id="logout-btn"
                    class="inline-flex items-center justify-center gap-2 bg-white text-red-600 hover:bg-red-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap">
              🔒 Sair
            </button>`
               : `
            <button type="button" data-info-modal="entrega"
                    class="inline-flex items-center justify-center gap-2 bg-white text-[#0a8754] hover:bg-emerald-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap">
              <span>🚚 Entrega</span>
            </button>
            <button type="button" data-info-modal="garantia"
                    class="inline-flex items-center justify-center gap-2 bg-white text-[#0a8754] hover:bg-emerald-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap">
              <span>✅ Garantia</span>
            </button>
            <button type="button" data-info-modal="pagamento"
                    class="inline-flex items-center justify-center gap-2 bg-white text-[#0a8754] hover:bg-emerald-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm whitespace-nowrap">
              <span>💳 Pagamento</span>
            </button>
            <button type="button" id="open-cart-btn"
                    class="relative inline-flex items-center justify-center gap-2 bg-white text-[#0a8754] hover:bg-emerald-50 font-bold px-4 py-2.5 rounded-lg shadow transition text-sm">
              <span>🛒 Carrinho</span>
              <span id="cart-badge" class="absolute top-0 right-0 flex items-center justify-center min-w-5 h-5 bg-red-600 text-white text-[10px] font-bold rounded-full pointer-events-none ${cartCount() === 0 ? 'hidden' : ''}">${cartCount()}</span>
            </button>
            <a href="https://wa.me/c/559285617019"
               target="_blank" rel="noopener"
               class="inline-flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#20ba5a] text-white font-bold px-4 py-2.5 rounded-lg shadow transition text-sm">
              <img src="images/Loja_img.png" alt="" class="w-4 h-4 rounded-full object-cover" onerror="this.remove()" />
              <span>Atendimento WhatsApp</span>
            </a>            `
            }
          </div>
          </div>
        </div>
        \n
    ${perfil === 'lojista' ? renderFinanceSummary() : ''}

    <!-- Main Content Area -->
    <main class="max-w-6xl mx-auto px-4 py-6 print:hidden"${revealAttr}>
      ${renderTabContent(filtered)}
    </main>

    <!-- Footer -->
    <footer class="site-footer mt-12 py-8 text-center text-xs print:hidden">
      <div class="max-w-6xl mx-auto px-4 space-y-1.5">
        <p class="text-emerald-100/85">Catálogo centralizado de eletrônicos em Manaus/AM • Fonte única em <code class="font-mono bg-white/10 px-1.5 py-0.5 rounded text-emerald-50">catalog-data.json</code></p>
        <p class="text-emerald-100/60">Gera simultaneamente HTML responsivo, Markdown consolidado e API JSON estruturada.</p>
      </div>
    </footer>

    ${perfil === 'cliente' ? renderCartDrawer() : ''}
    ${renderProductDrawer()}

    <!-- Info Modals -->
    ${renderInfoModal()}

    <!-- Operation Success Modal -->
    ${renderOperationSuccessModal()}

    <!-- Product Toggle Confirm Modal -->
    ${renderProductToggleConfirmModal()}

    <!-- Clear Cart Confirm Modal -->
    ${renderClearCartConfirmModal()}
    <!-- Product Modal -->
    ${renderProductModal()}

    <!-- Relatório do pedido (só aparece na impressão → Salvar como PDF) -->
    <div id="order-report" class="hidden print:block">${cart.length > 0 ? buildOrderReportInner() : ''}</div>
  `;

  const nextDrawerBody = document.getElementById('cart-drawer-body');
  if (nextDrawerBody) nextDrawerBody.scrollTop = drawerScroll;
  const nextDetailBody = document.getElementById('product-detail-body');
  if (nextDetailBody) nextDetailBody.scrollTop = detailScroll;

  document.body.style.overflow = cartOpen || detailOpen || infoModalOpen || productToggleConfirm || clearCartConfirmOpen || operationSuccess ? 'hidden' : '';

  attachEventListeners();
}

function renderTabContent(filtered: { category: Category; product: Product }[]): string {
  if (perfil === 'prestador') {
    if (activeTab === 'gestao') return renderPrestadorGestao();
    if (activeTab === 'sync') return renderPrestadorSync();
    if (activeTab === 'relatorios') return renderPrestadorRelatorios();
    if (activeTab === 'solicitacoes') return renderPrestadorSolicitacoes();
    if (activeTab === 'historico') return renderPublicationHistory(historyPrestador, 'prestador');
    return renderPrestadorGestao(); // default
  }
  if (perfil === 'lojista') {
    if (activeTab === 'catalog') return renderCatalogDataTable();
    if (activeTab === 'table') return renderTableView();
    if (activeTab === 'engagement') return renderEngagementView();
    if (activeTab === 'historico') return renderPublicationHistory(historyLojista, 'lojista');
  }
  return renderCatalogView(filtered);
}

// ════════════════════════════════════════════════════════════════
// PRESTADOR — TABS PRÓPRIAS (Gestão / Sync WhatsApp / Relatórios)
// ════════════════════════════════════════════════════════════════

function renderPrestadorGestao(): string {
  const cats = catalog.categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  return `
    <div class="bg-white rounded-xl shadow p-6">
      <h2 class="text-lg font-bold text-zinc-900 mb-4">📦 Gestão de Importação</h2>
      <p class="text-zinc-500 text-sm mb-6">Importar produtos em massa via CSV. O arquivo deve conter colunas: id, code, name, price, cost, category_id, status.</p>
      
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div>
          <label class="block text-sm font-medium text-zinc-700 mb-2">Selecionar arquivo CSV</label>
          <input type="file" id="bulk-csv-file" accept=".csv" class="block w-full text-sm text-zinc-500 file:mr-4 file:py-2 file:px-4 file:rounded file:border-0 file:text-sm file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100"/>
          <p class="mt-2 text-xs text-zinc-400">Máximo 500 linhas por upload.</p>
        </div>
        <div>
          <label class="block text-sm font-medium text-zinc-700 mb-2">Categoria destino</label>
          <select id="bulk-category-select" class="w-full p-2 border border-zinc-200 rounded bg-zinc-50 text-zinc-900 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500">
            <option value="">(usar category_id do CSV)</option>
            ${cats}
          </select>
        </div>
      </div>

      <div id="bulk-preview" class="hidden mt-6">
        <h3 class="text-sm font-semibold text-zinc-700 mb-2">Pré-visualização (primeiras 10 linhas)</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-sm border border-zinc-200 rounded">
            <thead class="bg-zinc-50">
              <tr><th class="p-3 border-b border-zinc-200 text-left text-zinc-500">#</th><th class="p-3 border-b border-zinc-200 text-left text-zinc-500">code</th><th class="p-3 border-b border-zinc-200 text-left text-zinc-500">name</th><th class="p-3 border-b border-zinc-200 text-left text-zinc-500">price</th><th class="p-3 border-b border-zinc-200 text-left text-zinc-500">category</th></tr>
            </thead>
            <tbody id="bulk-preview-body" class="text-zinc-600"></tbody>
          </table>
        </div>
        <p id="bulk-preview-count" class="mt-2 text-xs text-zinc-400"></p>
      </div>

      <button id="bulk-import-btn" class="mt-6 px-6 py-2.5 bg-emerald-600 text-white font-bold rounded hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed" disabled>
        🚀 Importar Produtos
      </button>
      <div id="bulk-result" class="mt-4 hidden"></div>
    </div>
  `;
}

function renderPrestadorSync(): string {
  return `
    <div class="bg-white rounded-xl shadow p-6">
      <h2 class="text-lg font-bold text-zinc-900 mb-4">📱 Sync WhatsApp Business</h2>
      <p class="text-zinc-500 text-sm mb-6">Sincronizar produtos de um catálogo do WhatsApp Business para esta loja.</p>
      
      <div class="space-y-4">
        <div>
          <label class="block text-sm font-medium text-zinc-700 mb-2">URL do catálogo WB</label>
          <input type="text" id="sync-wb-url" placeholder="https://wa.me/..." class="w-full p-2 border border-zinc-200 rounded bg-zinc-50 text-zinc-900 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"/>
        </div>
        <div>
          <label class="block text-sm font-medium text-zinc-700 mb-2">Categoria destino</label>
          <select id="sync-category-select" class="w-full p-2 border border-zinc-200 rounded bg-zinc-50 text-zinc-900 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500">
            <option value="">(selecionar categoria)</option>
            ${catalog.categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <button id="sync-wb-btn" class="px-6 py-2.5 bg-amber-600 text-white font-bold rounded hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed" disabled>
          🔄 Sincronizar
        </button>
        <div id="sync-result" class="mt-4 hidden p-3 rounded bg-amber-50 border border-amber-100 text-amber-800 text-sm"></div>
      </div>
    </div>
  `;
}

function renderPrestadorRelatorios(): string {
  return `
    <div class="bg-white rounded-xl shadow p-6">
      <h2 class="text-lg font-bold text-zinc-900 mb-4">📊 Relatórios de Engajamento</h2>
      <p class="text-zinc-500 text-sm mb-6">Produtos mais visualizados e clicados no período selecionado.</p>
      
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div>
          <label class="block text-sm font-medium text-zinc-700 mb-2">Período</label>
          <select id="report-period" class="w-full p-2 border border-zinc-200 rounded bg-zinc-50 text-zinc-900 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500">
            <option value="30">Últimos 30 dias</option>
            <option value="60">Últimos 60 dias</option>
            <option value="90">Últimos 90 dias</option>
          </select>
        </div>
        <div>
          <label class="block text-sm font-medium text-zinc-700 mb-2">Categoria</label>
          <select id="report-category" class="w-full p-2 border border-zinc-200 rounded bg-zinc-50 text-zinc-900 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500">
            <option value="">Todas</option>
            ${catalog.categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <button id="report-fetch-btn" class="px-6 py-2.5 bg-emerald-600 text-white font-bold rounded hover:bg-emerald-700">🔍 Buscar</button>
      </div>

      <div id="report-loading" class="hidden flex items-center gap-2 text-sm text-zinc-500">⏳ Carregando...</div>
      <div id="report-result" class="mt-4"></div>
      <div id="report-empty" class="hidden mt-8 text-center py-8">
        <p class="text-zinc-400 text-sm">Nenhum dado de engajamento encontrado.</p>
      </div>
    </div>
  `;
}

let solicitacoesPendentes: any[] = [];
let solicitacoesLoading = false;

async function loadSolicitacoesPendentes(): Promise<void> {
  try {
    solicitacoesLoading = true;
    renderApp();
    const res = await fetch('/api/prestador/solicitacoes-pendentes');
    if (res.ok) {
      const data = await res.json();
      solicitacoesPendentes = data?.solicitacoes || [];
    } else {
      solicitacoesPendentes = [];
    }
  } catch (err) {
    console.error('[Prestador] Erro ao carregar solicitações:', err);
    solicitacoesPendentes = [];
  } finally {
    solicitacoesLoading = false;
    renderApp();
  }
}

function renderPrestadorSolicitacoes(): string {
  const items = solicitacoesPendentes || [];
  if (solicitacoesLoading) {
    return `
      <div class="bg-white rounded-xl shadow p-6">
        <h2 class="text-lg font-bold text-zinc-900 mb-4">📋 Solicitações de Publicação</h2>
        <div class="flex items-center gap-2 text-sm text-zinc-500">⏳ Carregando solicitações...</div>
      </div>
    `;
  }

  if (items.length === 0) {
    return `
      <div class="bg-white rounded-xl shadow p-6">
        <h2 class="text-lg font-bold text-zinc-900 mb-4">📋 Solicitações de Publicação</h2>
        <p class="text-zinc-400 text-sm mt-4">Nenhuma solicitação pendente no momento.</p>
        <button id="refresh-solicitacoes-btn" class="mt-4 px-4 py-2 bg-emerald-600 text-white font-bold rounded hover:bg-emerald-700">
          🔄 Atualizar lista
        </button>
      </div>
    `;
  }

  const rows = items.map((p: any) => {
    const catName = p.category_name || p.categories?.name || p.category_id || '';
    const statusBadge = p.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-500';
    const statusText = p.status === 'active' ? 'Ativo' : 'Inativo';
    const action = p.action || 'publish';
    const actionText = action === 'deactivate' ? '⏸️ Desativar' :
                       action === 'activate' ? '✅ Ativar' :
                       action === 'update' ? '✏️ Atualizar' :
                       '🚀 Publicar';
    return `
      <tr class="border-b border-zinc-100 text-xs hover:bg-zinc-50">
        <td class="p-3 font-medium text-zinc-900">${escapeHtml(p.name || '')}</td>
        <td class="p-3 font-mono text-right text-zinc-600">${escapeHtml(p.code || '')}</td>
        <td class="p-3 text-zinc-600">${escapeHtml(catName)}</td>
        <td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${statusBadge}">${statusText}</span></td>
        <td class="p-3 text-center"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700">${escapeHtml(actionText)}</span></td>
        <td class="p-3 text-center">
          <button type="button" data-aprovar-publicacao="${p.id}" class="px-3 py-1 text-xs font-bold text-white bg-emerald-600 rounded hover:bg-emerald-700 transition-colors">✅ Aprovar</button>
        </td>
        <td class="p-3 text-center">
          <button type="button" data-rejeitar-publicacao="${p.id}" class="px-3 py-1 text-xs font-bold text-white bg-red-600 rounded hover:bg-red-700 transition-colors">❌ Rejeitar</button>
        </td>
      </tr>
    `;
  }).join('');

  return `
    <div class="bg-white rounded-xl shadow p-6">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-lg font-bold text-zinc-900">📋 Solicitações de Publicação</h2>
        <button id="refresh-solicitacoes-btn" class="px-3 py-1 text-xs bg-emerald-600 text-white rounded hover:bg-emerald-700">🔄 Atualizar</button>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm border border-zinc-200 rounded">
          <thead class="bg-zinc-50">
            <tr>
              <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Produto</th>
              <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Código</th>
              <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Categoria</th>
              <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Status</th>
              <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Solicitação</th>
              <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Aprovar</th>
              <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Rejeitar</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
      <p class="mt-3 text-xs text-zinc-500">Os produtos aprovados serão publicados automaticamente no catálogo do cliente após deploy.</p>
    </div>
  `;
}

// ── Event delegation para botões de aprovar/rejeitar publicação ──
document.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const btnAprovar = target.closest('[data-aprovar-publicacao]');
  const btnRejeitar = target.closest('[data-rejeitar-publicacao]');
  const btnRefresh = target.closest('#refresh-solicitacoes-btn');

  if (btnAprovar) {
    e.preventDefault();
    const productId = btnAprovar.getAttribute('data-aprovar-publicacao')!;
    const btn = btnAprovar as HTMLButtonElement;
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '⏳ Publicando...';
    try {
      const jsonHeaders = { 'Content-Type': 'application/json' };
      const res = await fetch('/api/prestador/aprovar-publicacao', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ productId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) throw new Error(data.error || data.message || `HTTP ${res.status}`);
      showToast(data.message || 'Produto aprovado e publicado!');
      await loadSolicitacoesPendentes();
    } catch (err: any) {
      showToast('Falha ao aprovar publicação: ' + (err?.message || 'erro desconhecido'));
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
    return;
  }

  if (btnRejeitar) {
    e.preventDefault();
    const productId = btnRejeitar.getAttribute('data-rejeitar-publicacao')!;
    const btn = btnRejeitar as HTMLButtonElement;
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '⏳...';
    try {
      const jsonHeaders = { 'Content-Type': 'application/json' };
      const res = await fetch('/api/prestador/rejeitar-publicacao', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ productId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showToast('Solicitação rejeitada.');
      await loadSolicitacoesPendentes();
    } catch (err: any) {
      showToast('Falha ao rejeitar solicitação: ' + (err?.message || 'erro desconhecido'));
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
    return;
  }

  if (btnRefresh) {
    e.preventDefault();
    await loadSolicitacoesPendentes();
    return;
  }
});

// Carrega solicitações quando a aba solicitacoes é ativada (feito no handler de tabs acima)

function renderCatalogDataTable(): string {
  // Collect all products
  const allRows: { product: Product; category: Category }[] = [];
  for (const cat of catalog.categories) {
    for (const p of cat.products) {
      allRows.push({ product: p, category: cat });
    }
  }

  // Filter
  const q = catalogDtSearch.trim().toLowerCase();
  let filtered = allRows.filter(({ product: p, category: cat }) => {
    if (catalogDtCategory !== 'all' && cat.id !== catalogDtCategory) return false;
    const status = p.enabled === false ? 'inactive' : 'active';
    if (catalogDtStatus !== 'all' && status !== catalogDtStatus) return false;
    if (q) {
      const matchName = p.name.toLowerCase().includes(q);
      const matchCode = p.code.toLowerCase().includes(q);
      if (!matchName && !matchCode) return false;
    }
    return true;
  });

  // Sort
  filtered.sort((a, b) => {
    let va: any, vb: any;
    switch (catalogDtSortCol) {
      case 'name': va = a.product.name; vb = b.product.name; break;
      case 'price': va = a.product.price; vb = b.product.price; break;
      case 'cost': va = a.product.cost ?? 0; vb = b.product.cost ?? 0; break;
      case 'category': va = a.category.name; vb = b.category.name; break;
      case 'status': va = a.product.enabled === false ? 'inactive' : 'active'; vb = b.product.enabled === false ? 'inactive' : 'active'; break;
    }
    let cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return catalogDtSortDir === 'asc' ? cmp : -cmp;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / CATALOG_DT_PAGE_SIZE));
  if (catalogDtPage > totalPages) catalogDtPage = totalPages;
  if (catalogDtPage < 1) catalogDtPage = 1;
  const start = (catalogDtPage - 1) * CATALOG_DT_PAGE_SIZE;
  const pageRows = filtered.slice(start, start + CATALOG_DT_PAGE_SIZE);

  const sortIcon = (col: string) => catalogDtSortCol === col ? (catalogDtSortDir === 'asc' ? '▲' : '▼') : '⇅';

  const th = (col: string, label: string) => `
    <th class="p-3 text-left text-[11px] uppercase font-bold text-zinc-500 cursor-pointer select-none hover:text-zinc-900" data-dt-sort="${col}">
      ${label} <span class="text-[10px]">${sortIcon(col)}</span>
    </th>`;

  const categoryOptions = catalog.categories.map((c) => `<option value="${c.id}" ${catalogDtCategory === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');

  const rowsHtml = pageRows.map(({ product: p, category: cat }) => {
    const status = p.enabled === false ? 'inactive' : 'active';
    const statusLabel = status === 'active' ? 'Ativo' : 'Inativo';
    return `
      <tr class="border-b border-zinc-100 text-xs hover:bg-zinc-50">
        <td class="p-3 font-medium text-zinc-900 cursor-pointer hover:bg-zinc-100" data-inline-edit="name" data-product-id="${p.id}">${escapeHtml(p.name)}</td>
        <td class="p-3 font-mono text-right text-emerald-700 font-bold cursor-pointer hover:bg-zinc-100" data-inline-edit="price" data-product-id="${p.id}">${brl(p.price)}</td>
        <td class="p-3 font-mono text-right text-zinc-600 cursor-pointer hover:bg-zinc-100" data-inline-edit="cost" data-product-id="${p.id}">${brl(p.cost)}</td>
        <td class="p-3 text-center text-zinc-500">—</td>
        <td class="p-3 text-zinc-600">${cat.icon} ${escapeHtml(cat.name)}</td>
        <td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-500'}">${statusLabel}</span></td>
        <td class="p-3"><button type="button" data-pm-edit="${p.id}" class="px-2 py-1 text-[10px] font-bold text-[#0a8754] border border-[#0a8754] rounded hover:bg-emerald-50">Editar</button></td>
      </tr>`;
  }).join('');

  // Pagination nav
  const pageBtns: string[] = [];
  const prevDisabled = catalogDtPage <= 1;
  const nextDisabled = catalogDtPage >= totalPages;
  pageBtns.push(`<button class="nav-tab px-3 py-1.5 rounded-lg text-xs font-bold ${prevDisabled ? 'bg-zinc-100 text-zinc-400' : 'bg-white text-[#0a8754] hover:bg-emerald-50'} border border-zinc-200" data-dt-page="${catalogDtPage - 1}" ${prevDisabled ? 'disabled' : ''}>◀ Anterior</button>`);
  pageBtns.push(`<span class="text-xs text-zinc-500 px-2">Página ${catalogDtPage} de ${totalPages}</span>`);
  pageBtns.push(`<button class="nav-tab px-3 py-1.5 rounded-lg text-xs font-bold ${nextDisabled ? 'bg-zinc-100 text-zinc-400' : 'bg-white text-[#0a8754] hover:bg-emerald-50'} border border-zinc-200" data-dt-page="${catalogDtPage + 1}" ${nextDisabled ? 'disabled' : ''}>Próxima ▶</button>`);

  return `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-xl border border-zinc-200 shadow-xs space-y-3">
        <div class="flex flex-col sm:flex-row gap-3">
          <div class="relative flex-1">
            <input type="text" id="dt-search" value="${escapeHtml(catalogDtSearch)}" placeholder="Buscar por nome ou SKU..." class="w-full pl-3 pr-4 py-2 border border-zinc-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#0a8754] text-zinc-900" />
          </div>
          <select id="dt-category" class="border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-900">
            <option value="all" ${catalogDtCategory === 'all' ? 'selected' : ''}>Todas categorias</option>
            ${categoryOptions}
          </select>
          <select id="dt-status" class="border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-900">
            <option value="all" ${catalogDtStatus === 'all' ? 'selected' : ''}>Todos status</option>
            <option value="active" ${catalogDtStatus === 'active' ? 'selected' : ''}>Ativo</option>
            <option value="inactive" ${catalogDtStatus === 'inactive' ? 'selected' : ''}>Inativo</option>
          </select>
        </div>
        <div class="flex items-center justify-between">
          <div class="text-xs text-zinc-500">Exibindo ${pageRows.length} de ${total} produtos</div>
          <div class="flex gap-2">
            <button type="button" data-import-csv class="px-3 py-1.5 bg-white text-[#0a8754] text-xs font-bold rounded-lg border border-[#0a8754] hover:bg-emerald-50 transition">📥 Importar CSV</button>
            <input type="file" id="csv-file-input" accept=".csv" class="hidden" />
            <button type="button" data-export-csv class="px-3 py-1.5 bg-white border border-zinc-300 text-zinc-700 text-xs font-bold rounded-lg hover:bg-zinc-50 transition">⬇ Exportar CSV</button>
            <button type="button" data-pm-new class="px-3 py-1.5 bg-[#0a8754] text-white text-xs font-bold rounded-lg hover:bg-emerald-700 transition">+ Novo Produto</button>
          </div>
        </div>
      </div>

      <div class="bg-white rounded-xl border border-zinc-200 shadow-xs overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-left">
            <thead class="bg-zinc-50 border-b border-zinc-200">
              <tr>
                ${th('name', 'Nome')}
                ${th('price', 'Preço')}
                ${th('cost', 'Custo')}
                <th class="p-3 text-[11px] uppercase font-bold text-zinc-500">Estoque</th>
                ${th('category', 'Categoria')}
                ${th('status', 'Status')}
                 <th class="p-3 text-[11px] uppercase font-bold text-zinc-500">Ações</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="7" class="p-6 text-center text-zinc-500">Nenhum produto encontrado</td></tr>'}</tbody>
          </table>
        </div>
      </div>

      <div class="flex items-center justify-center gap-2">${pageBtns.join('')}</div>
    </div>
  `;
}

function renderCatalogView(filtered: { category: Category; product: Product }[]): string {
  // Dados das categorias (compartilhados entre chips mobile e sidebar desktop)
  const categories = [
    { id: 'all', name: 'Todas', icon: '🌐', count: totalProducts },
    ...catalog.categories.map((c) => ({
      id: c.id,
      name: c.name,
      icon: c.icon,
      count: c.products.filter(isEnabled).length,
    })),
  ];

  // Category quick filter chips (mobile — somem no desktop, vira sidebar)
  const categoryChips = categories
    .map(
      (cat) => `
      <button class="cat-filter-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition border ${
        catalogDtCategory === cat.id
          ? 'bg-[#0a8754] text-white border-[#0a8754] shadow-xs'
          : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'
      }" data-cat="${cat.id}">
        <span>${cat.icon}</span>
        <span>${escapeHtml(cat.name)}</span>
        <span class="opacity-75 font-normal">(${cat.count})</span>
      </button>`
    )
    .join('');

  // Sidebar vertical de categorias (desktop ≥lg) — mesma classe p/ listeners
  const categoryList = categories
    .map((cat) => {
      const active = catalogDtCategory === cat.id;
      return `
      <button class="cat-filter-btn w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm transition border ${
        active
          ? 'bg-[#0a8754] text-white border-[#0a8754] shadow-xs font-semibold'
          : 'text-zinc-700 border-transparent hover:bg-zinc-50'
      }" data-cat="${cat.id}">
        <span class="shrink-0">${cat.icon}</span>
        <span class="flex-1 text-left truncate">${escapeHtml(cat.name)}</span>
        <span class="font-mono text-[11px] tabular-nums ${active ? 'text-emerald-100' : 'text-zinc-400'}">${cat.count}</span>
      </button>`;
    })
    .join('');

  // Tag filter chips
  const tagChips = [
    'all',
    'mais-vendido',
    'kit',
    'gamer',
    'entrada',
    'intermediario',
    'premium',
    'esportivo',
    'usb-c',
  ]
    .map((tag) => {
      const label =
        tag === 'all'
          ? 'Todos os tipos'
          : tag === 'kit'
          ? '🎁 Kits'
          : tag === 'mais-vendido'
          ? '🔥 Mais Vendidos'
          : tag === 'gamer'
          ? '🎮 Gamer'
          : tag.charAt(0).toUpperCase() + tag.slice(1);
      return `
        <button class="tag-filter-btn px-2.5 py-1 rounded-md text-xs font-medium transition ${
          catalogDtStatus === tag
            ? 'bg-zinc-900 text-white'
            : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200'
        }" data-tag="${tag}">
          ${label}
        </button>
      `;
    })
    .join('');

  // Products grid or empty
  let productsHtml = '';
  if (filtered.length === 0) {
    productsHtml = `
      <div class="bg-white rounded-xl border border-zinc-200 p-12 text-center text-zinc-500">
        <p class="text-3xl mb-2" aria-hidden="true">🔍</p>
        <p class="text-base font-semibold text-zinc-800">Nenhum produto encontrado</p>
        <p class="text-sm text-zinc-500 mt-1">Tente buscar por outro termo ou limpe os filtros de categoria.</p>
        <button id="clear-filters-btn" class="mt-4 px-4 py-2 bg-[#0a8754] text-white rounded-lg text-xs font-bold hover:bg-emerald-700 transition">
          Limpar Filtros
        </button>
      </div>
    `;
  } else {
    // Group by category if "all" is selected and no search query, or show direct cards
    productsHtml = `
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        ${filtered
          .map(({ category, product: p }, idx) => {
            const isKit = (p.tags || []).includes('kit');
            const isTop = (p.tags || []).includes('mais-vendido');
            const cost = p.cost ?? 0;
            const margin =
              cost > 0 ? Math.round(((p.price - cost) / cost) * 100) : 0;
            const profit = p.price - cost;

            return `
              <article style="--i:${idx}" class="bg-white rounded-xl border border-zinc-200 shadow-xs hover:shadow-xl hover:-translate-y-1 transition-all duration-200 flex flex-col overflow-hidden cursor-pointer group" data-product-id="${p.id}" data-open-product="${p.id}" data-track-impression="${p.id}">
                <div class="card-media relative h-44 border-b border-zinc-100 flex items-center justify-center overflow-hidden">
                  <span class="text-5xl opacity-40 select-none">${category.icon}</span>
                  ${
                    p.image
                      ? `<img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy" class="absolute inset-0 w-full h-full object-contain p-3" onerror="this.remove()" />`
                      : ''
                  }
                  <div class="absolute bottom-2 right-2 bg-white/90 text-zinc-700 text-[10px] font-semibold px-2 py-1 rounded shadow-sm opacity-0 group-hover:opacity-100 transition">Ver detalhes</div>
                </div>
                <div class="p-4 flex-1 flex flex-col">
                  <!-- Header: category & badges -->
                  <div class="flex items-center justify-between gap-2 mb-2">
                    <span class="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded flex items-center gap-1">
                      <span>${category.icon}</span>
                      <span>${escapeHtml(category.name)}</span>
                    </span>
                    <div class="flex gap-1">
                      ${isTop ? '<span class="bg-amber-100 text-amber-800 text-[10px] font-bold px-1.5 py-0.5 rounded">🔥 TOP</span>' : ''}
                      ${isKit ? '<span class="bg-orange-100 text-orange-800 text-[10px] font-bold px-1.5 py-0.5 rounded">🎁 KIT</span>' : ''}
                      ${perfil !== 'lojista' ? `<span class="eng-badge" data-eng-badge="${p.id}" style="display:none">💬 <span class="eng-count">0</span></span>` : ''}
                    </div>
                  </div>

                  <!-- Product Name & Code -->
                  <h3 class="font-bold text-zinc-900 text-base leading-snug">
                    ${escapeHtml(p.name)}
                  </h3>
                  <p class="mt-1 mb-3">
                    <span class="font-mono text-[11px] tracking-wide text-zinc-400 bg-zinc-100 px-1.5 py-0.5 rounded">Cód ${escapeHtml(p.code)}</span>
                  </p>

                  <!-- Highlights -->
                  <ul class="text-xs text-zinc-600 space-y-1 mb-4 flex-1">
                    ${p.highlights
                      .map(
                        (h) => `
                      <li class="flex items-start gap-1.5">
                        <span class="text-emerald-600 mt-0.5 font-bold">✓</span>
                        <span>${escapeHtml(h)}</span>
                      </li>
                    `
                      )
                      .join('')}
                  </ul>

                  <!-- Pricing Box -->
                  <div class="pt-3 border-t border-zinc-100 mb-3">
                    <div class="flex items-baseline justify-between">
                      <span class="font-mono text-[11px] text-zinc-400">à vista</span>
                      <div class="text-right">
                        <span class="display-text text-xl tabular-nums text-[#0a8754]">${brl(p.price)}</span>
                        ${
                          p.price_max && p.price_max > p.price
                            ? `<span class="block text-[11px] text-zinc-400 tabular-nums">até ${brl(p.price_max)}</span>`
                            : ''
                        }
                      </div>
                    </div>

                    ${
                      perfil === 'lojista' && showCostMargins
                        ? `
                      <div class="mt-2 pt-2 border-t border-dashed border-zinc-200 text-xs bg-zinc-50 -mx-4 -mb-3 p-3">
                        <div class="grid grid-cols-3 gap-1 text-center font-mono">
                          <div>
                            <span class="text-[10px] text-zinc-400 block uppercase">Custo</span>
                            <span class="text-zinc-700 font-semibold">${brl(p.cost)}</span>
                          </div>
                          <div>
                            <span class="text-[10px] text-zinc-400 block uppercase">Lucro</span>
                            <span class="text-emerald-700 font-semibold">${brl(profit)}</span>
                          </div>
                          <div>
                            <span class="text-[10px] text-zinc-400 block uppercase">Margem</span>
                            <span class="text-indigo-700 font-bold">${margin}%</span>
                          </div>
                        </div>
                      </div>
                    `
                        : ''
                    }
                  </div>

                  ${perfil === 'cliente' ? `
                  <!-- Cart CTA Button -->
                  <button type="button"
                          data-add-to-cart="${p.id}"
                          class="w-full inline-flex items-center justify-center gap-2 bg-[#0a8754] hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-lg text-sm shadow-xs transition">
                    <span>🛒 Adicionar no carrinho</span>
                  </button>

                  <!-- WhatsApp do produto -->
                  <a href="${getWhatsAppUrl(p)}" target="_blank" rel="noopener"
                     data-track-wa="${p.id}"
                     class="w-full inline-flex items-center justify-center gap-2 mt-2 bg-[#25D366] hover:bg-[#20ba5a] text-white font-bold py-2 px-4 rounded-lg text-sm shadow-xs transition">
                    <img src="images/Loja_img.png" alt="" class="w-4 h-4 rounded-full object-cover" onerror="this.remove()" />
                    <span>WhatsApp</span>
                  </a>
                  ` : ''}
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  }

  return `
    <div class="lg:grid lg:grid-cols-[230px_minmax(0,1fr)] lg:gap-5 lg:items-start">
      <!-- Sidebar de categorias (desktop ≥lg) -->
      <aside class="hidden lg:block sticky top-16 bg-white rounded-xl border border-zinc-200 shadow-xs p-2 max-h-[75vh] overflow-y-auto print:hidden">
        ${categoryList}
      </aside>

      <div class="space-y-4 min-w-0">
      <!-- Search & Filters Toolbar -->
      <div class="bg-white p-4 rounded-xl border border-zinc-200 shadow-xs space-y-3">
        <div class="flex flex-col sm:flex-row gap-3">
          <div class="relative flex-1">
            <span class="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-zinc-400">
              🔍
            </span>
            <input type="text"
                   id="search-input"
                   value="${escapeHtml(catalogDtSearch)}"
                   placeholder="Buscar modelo, código ou característica (ex: Smartwatch, D20, 60h, Type-C)..."
                   class="w-full pl-9 pr-4 py-2 border border-zinc-300 rounded-lg text-sm bg-white text-zinc-900 focus:outline-none focus:ring-2 focus:ring-[#0a8754] focus:border-[#0a8754]" />
            ${
              catalogDtSearch
                ? `<button id="clear-search-btn" class="absolute inset-y-0 right-0 pr-3 flex items-center text-zinc-400 hover:text-zinc-600">✕</button>`
                : ''
            }
          </div>

          <div class="flex gap-2">
            <select id="sort-select"
                    class="border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-[#0a8754]">
              <option value="default" ${catalogDtSortCol === 'default' ? 'selected' : ''}>Ordenação Padrão</option>
              <option value="price-asc" ${catalogDtSortCol === 'price-asc' ? 'selected' : ''}>Menor Preço</option>
              <option value="price-desc" ${catalogDtSortCol === 'price-desc' ? 'selected' : ''}>Maior Preço</option>
              <option value="name" ${catalogDtSortCol === 'name' ? 'selected' : ''}>Nome (A-Z)</option>
              ${perfil === 'lojista' ? `<option value="margin" ${catalogDtSortCol === 'margin' ? 'selected' : ''}>Maior Margem %</option>` : ''}
            </select>
          </div>
        </div>

        <!-- Category pills (mobile/tablet — no desktop é a sidebar) -->
        <div class="flex flex-wrap gap-1.5 pt-1 lg:hidden">
          ${categoryChips}
        </div>

        <!-- Tag chips -->
        <div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-zinc-100">
          <span class="text-xs text-zinc-400 mr-1">Filtro rápido:</span>
          ${tagChips}
        </div>
      </div>

      <!-- Results info bar -->
      <div class="flex items-center justify-between text-xs text-zinc-500 px-1">
        <span>Exibindo <strong>${filtered.length}</strong> de ${totalProducts} produtos</span>
        ${
          catalogDtCategory !== 'all' || catalogDtStatus !== 'all' || catalogDtSearch
            ? `<button id="reset-all-filters-btn" class="text-emerald-700 font-semibold hover:underline">Limpar todos os filtros</button>`
            : ''
        }
      </div>

      <!-- Grid -->
      ${productsHtml}
      </div>
    </div>
  `;
}

// 📜 Histórico de Publicação — renderiza tabela de solicitações/publicações
function renderPublicationHistory(historyData: any[], profile: 'lojista' | 'prestador'): string {
  const entries = historyData || [];
  if (entries.length === 0) {
    return `
    <div class="bg-white rounded-xl shadow p-6">
      <p class="text-zinc-500 text-sm mt-4">Nenhum registro de publicação encontrado.</p>
    </div>
    `;
  }

  // Lookup product name from catalog by product_id (fallback when API não envia nome)
  const findProductName = (productId: string): string => {
    try {
      for (const cat of catalog.categories) {
        const prod = cat.products.find((p: any) => p.id === productId);
        if (prod) return prod.name;
      }
      return '';
    } catch {
      return '';
    }
  };

  const formatDate = (dateStr: string | null | undefined): string => {
    if (!dateStr) return '—';
    try {
      const date = new Date(dateStr);
      return date.toLocaleDateString('pt-BR', { year: 'numeric', month: 'long', day: 'numeric' });
    } catch {
      return dateStr;
    }
  };

  const rows = entries.map((r: any, index: number) => {
    const productName = r.product_name || findProductName(r.product_id || '') || r.product_id || 'Produto';
    const requestedBy = r.requested_by || '—';
    const reviewedBy = r.reviewed_by || '—';
    const status = r.status || 'pending';
    const publishedAt = formatDate(r.published_at);
    const requestedAt = formatDate(r.requested_at);
    const publishNote = r.publish_note || r.note || '—';

    const statusClass = status === 'published' ? 'bg-emerald-100 text-emerald-800' :
                       status === 'approved' ? 'bg-emerald-50 text-emerald-700' :
                       status === 'rejected' ? 'bg-red-100 text-red-800' :
                       'bg-zinc-100 text-zinc-500';

    const statusText = status === 'published' ? 'Publicado' :
                       status === 'approved' ? 'Aprovado' :
                       status === 'rejected' ? 'Rejeitado' :
                       'Pendente';

    const action = r.requested_action || 'publish';
    const actionText = action === 'deactivate' ? '⏸️ Desativar' :
                       action === 'activate' ? '✅ Ativar' :
                       action === 'update' ? '✏️ Atualizar' :
                       '🚀 Publicar';

    return `
      <tr class="border-b border-zinc-100 text-xs hover:bg-zinc-50">
        <td class="p-3 font-medium text-zinc-900">${index + 1}</td>
        <td class="p-3 font-medium text-zinc-900">${escapeHtml(productName)}</td>
        <td class="p-3 text-zinc-600">${escapeHtml(requestedBy)}</td>
        <td class="p-3 text-zinc-600">${escapeHtml(actionText)}</td>
        <td class="p-3 text-zinc-600">${escapeHtml(reviewedBy)}</td>
        <td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${statusClass}">${escapeHtml(statusText)}</span></td>
        <td class="p-3 text-zinc-500">${requestedAt}</td>
        <td class="p-3 text-zinc-500">${publishedAt}</td>
        <td class="p-3 text-zinc-500">${escapeHtml(publishNote)}</td>
      </tr>
    `;
  }).join('');

  return `
  <div class="bg-white rounded-xl shadow p-6">
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-bold text-zinc-900">📜 Histórico de Publicação</h2>
      <p class="text-zinc-500 text-sm">${profile === 'lojista' ? 'Minhas solicitações' : 'Todas as solicitações'}</p>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full text-sm border border-zinc-200 rounded">
        <thead class="bg-zinc-50">
          <tr>
            <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">#</th>
            <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Produto</th>
            <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Solicitante</th>
            <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Solicitação</th>
            <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Revisor</th>
            <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Status</th>
            <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Solicitado em</th>
            <th class="p-3 border-b border-zinc-200 text-center text-zinc-500 text-xs font-bold">Publicado em</th>
            <th class="p-3 border-b border-zinc-200 text-left text-zinc-500 text-xs font-bold">Observação</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>
  `;
}

function renderTableView(): string {
  let totalCost = 0;
  let totalPrice = 0;
  let allCount = 0;

  const rows = catalog.categories.flatMap((cat) =>
    cat.products.filter(isEnabled).map((p) => {
      const cost = p.cost ?? 0;
      totalCost += cost;
      totalPrice += p.price;
      allCount++;
      const margin = cost > 0 ? Math.round(((p.price - cost) / cost) * 100) : 0;
      const profit = p.price - cost;
      return `
        <tr class="hover:bg-zinc-50 border-b border-zinc-100 text-xs">
          <td class="p-3 font-medium text-zinc-900">${escapeHtml(p.name)}</td>
          <td class="p-3 text-zinc-500 font-mono">${escapeHtml(p.code)}</td>
          <td class="p-3 text-zinc-600">${cat.icon} ${escapeHtml(cat.name)}</td>
          <td class="p-3 font-mono text-right text-zinc-600">${brl(cost)}</td>
          <td class="p-3 font-mono text-right font-bold text-emerald-700">${brl(p.price)}</td>
          <td class="p-3 font-mono text-right text-zinc-700">${brl(profit)}</td>
          <td class="p-3 font-mono text-right font-semibold ${margin >= 100 ? 'text-emerald-600' : 'text-amber-600'}">${margin}%</td>
          ${perfil === 'cliente' ? `<td class="p-3 text-right">
            <a href="${getWhatsAppUrl(p)}" target="_blank" rel="noopener" class="text-emerald-600 hover:text-emerald-800 font-semibold">
              WhatsApp ↗
            </a>
          </td>` : '<td></td>'}
        </tr>
      `;
    })
  );

  const avgMargin = totalCost > 0 ? Math.round(((totalPrice - totalCost) / totalCost) * 100) : 0;

  return `
    <div class="space-y-4">
      <!-- Summary metrics cards -->
      <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div class="bg-white p-4 rounded-xl border border-zinc-200">
          <span class="text-xs text-zinc-400 uppercase font-semibold">Total de SKUs</span>
          <p class="text-2xl font-black text-zinc-900 mt-1">${allCount}</p>
        </div>
        <div class="bg-white p-4 rounded-xl border border-zinc-200">
          <span class="text-xs text-zinc-400 uppercase font-semibold">Custo Total 1 Unidade</span>
          <p class="text-2xl font-black text-zinc-900 mt-1">${brl(totalCost)}</p>
        </div>
        <div class="bg-white p-4 rounded-xl border border-zinc-200">
          <span class="text-xs text-zinc-400 uppercase font-semibold">Venda Total 1 Unidade</span>
          <p class="text-2xl font-black text-emerald-700 mt-1">${brl(totalPrice)}</p>
        </div>
        <div class="bg-white p-4 rounded-xl border border-zinc-200">
          <span class="text-xs text-zinc-400 uppercase font-semibold">Margem Média Bruta</span>
          <p class="text-2xl font-black text-indigo-700 mt-1">${avgMargin}%</p>
        </div>
      </div>

      <!-- Table Container -->
      <div class="bg-white rounded-xl border border-zinc-200 shadow-xs overflow-hidden">
        <div class="p-4 border-b border-zinc-200 flex items-center justify-between">
          <div>
            <h2 class="text-base font-bold text-zinc-900">Tabela Consolidada de Produtos & Margens</h2>
            <p class="text-xs text-zinc-500">Dados diretos de custo e preço em Manaus/AM</p>
          </div>
          <button id="copy-table-csv-btn" class="px-3 py-1.5 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 text-xs font-semibold rounded-lg transition">
            📋 Copiar CSV
          </button>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left">
            <thead class="bg-zinc-50 border-b border-zinc-200 text-[11px] uppercase font-bold text-zinc-500">
              <tr>
                <th class="p-3">Produto</th>
                <th class="p-3">Código</th>
                <th class="p-3">Categoria</th>
                <th class="p-3 text-right">Custo Atacado</th>
                <th class="p-3 text-right">Preço Venda</th>
                <th class="p-3 text-right">Lucro Un.</th>
                <th class="p-3 text-right">Margem %</th>
                <th class="p-3 text-right">Ação</th>
              </tr>
            </thead>
            <tbody>
              ${rows.join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// ── Engajamento (lojista) ──────────────────────────────────────────────

function renderEngagementView(): string {
  const categories = catalog.categories.map((c) => c.id);
  const categoryOptions = categories
    .map((id) => {
      const cat = catalog.categories.find((c) => c.id === id);
      return `<option value="${escapeHtml(id)}">${escapeHtml(cat?.name || id)}</option>`;
    })
    .join('');

  return `
    <div class="space-y-6">
      <!-- Header -->
      <div class="bg-white p-6 rounded-xl border border-zinc-200 shadow-xs">
        <div class="flex items-center justify-between">
          <div>
            <h2 class="text-2xl font-black text-zinc-900 mb-1">📈 Engajamento de Produtos</h2>
            <p class="text-zinc-500 text-sm">Acompanhe impressões, visualizações de detalhes, cliques no WhatsApp, carrinho e pedidos.</p>
          </div>
          <div class="flex items-center gap-3">
            <button id="eng-refresh" class="bg-[#0a8754] hover:bg-emerald-700 text-white px-4 py-2 rounded-lg text-sm font-bold shadow-xs transition flex items-center gap-2" aria-label="Atualizar métricas de engajamento">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                <path d="M3 3v5h5"/>
                <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
                <path d="M16 21v-5h-5"/>
              </svg>
              Atualizar
            </button>
            <button id="eng-export-csv" class="bg-white border border-zinc-200 text-zinc-700 hover:bg-zinc-50 hover:text-emerald-700 px-4 py-2 rounded-lg text-sm font-semibold shadow-xs transition flex items-center gap-2" aria-label="Exportar dados de engajamento em CSV">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              Exportar CSV
            </button>
          </div>
        </div>
      </div>

      <!-- Filtros -->
      <div class="bg-white p-4 rounded-xl border border-zinc-200 shadow-xs">
        <div class="flex flex-col sm:flex-row gap-3 items-start sm:items-center flex-wrap">
          <div class="flex items-center gap-2">
            <label for="eng-period" class="text-xs font-semibold text-zinc-500">Período</label>
            <select id="eng-period" class="border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-900 focus:ring-2 focus:ring-[#0a8754]">
              <option value="7">Últimos 7 dias</option>
              <option value="30" selected>Últimos 30 dias</option>
              <option value="90">Últimos 90 dias</option>
            </select>
          </div>
          <div class="flex items-center gap-2">
            <label for="eng-top-n" class="text-xs font-semibold text-zinc-500">Top</label>
            <select id="eng-top-n" class="border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-900 focus:ring-2 focus:ring-[#0a8754]">
              <option value="5">5</option>
              <option value="10" selected>10</option>
              <option value="20">20</option>
            </select>
          </div>
          <div class="flex items-center gap-2 w-full sm:w-auto">
            <label for="eng-search" class="text-xs font-semibold text-zinc-500">Buscar produto</label>
            <input id="eng-search" type="text" placeholder="Nome do produto…" class="border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white w-full sm:w-48 focus:ring-2 focus:ring-[#0a8754]" autocomplete="off"/>
          </div>
        </div>
      </div>

      <!-- Métricas resumo — agrupadas por funil -->
      <div id="eng-metrics" class="grid grid-cols-2 md:grid-cols-4 gap-4">
        <!-- Grupo: Exposição -->
        <div class="bg-zinc-50 p-4 rounded-xl border border-zinc-200 text-center">
          <span class="text-[10px] text-zinc-500 uppercase font-semibold tracking-wider">Exposição</span>
          <div class="mt-2 space-y-1">
            <span class="text-xs text-zinc-400 uppercase font-semibold">Impressões</span>
            <p id="eng-metric-impressions" class="text-2xl font-black text-zinc-900 tabular-nums mt-0.5">—</p>
          </div>
        </div>
        <!-- Grupo: Interesse -->
        <div class="bg-zinc-50 p-4 rounded-xl border border-zinc-200 text-center">
          <span class="text-[10px] text-zinc-500 uppercase font-semibold tracking-wider">Interesse</span>
          <div class="mt-2 space-y-1">
            <span class="text-xs text-zinc-400 uppercase font-semibold">Visualizações (detalhe)</span>
            <p id="eng-metric-views" class="text-2xl font-black text-zinc-900 tabular-nums mt-0.5">—</p>
          </div>
        </div>
        <!-- Grupo: Ação -->
        <div class="bg-zinc-50 p-4 rounded-xl border border-zinc-200 text-center">
          <span class="text-[10px] text-zinc-500 uppercase font-semibold tracking-wider">Ação</span>
          <div class="mt-2 space-y-1">
            <span class="text-xs text-zinc-400 uppercase font-semibold">Cliques WhatsApp</span>
            <p id="eng-metric-wa" class="text-2xl font-black text-emerald-700 tabular-nums mt-0.5">—</p>
          </div>
          <div class="mt-1.5 space-y-1">
            <span class="text-xs text-zinc-400 uppercase font-semibold">Adicionou Carrinho</span>
            <p id="eng-metric-cart" class="text-xl font-black text-amber-700 tabular-nums mt-0.5">—</p>
          </div>
        </div>
        <!-- Grupo: Conversão (hero) -->
        <div class="bg-[#0a8754] p-4 rounded-xl text-center text-white shadow-sm">
          <span class="text-[10px] text-emerald-200 uppercase font-semibold tracking-wider">Conversão</span>
          <div class="mt-2 space-y-1">
            <span class="text-xs text-emerald-200 uppercase font-semibold">Pedidos via WhatsApp</span>
            <p id="eng-metric-orders" class="text-3xl font-black tabular-nums mt-0.5">—</p>
          </div>
        </div>
      </div>

      <!-- Gráficos de engajamento (um por métrica) -->
      <div class="bg-white p-6 rounded-xl border border-zinc-200 shadow-xs">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-bold text-zinc-900">📊 Top produtos por métrica</h3>
          <span id="eng-chart-period" class="text-xs text-zinc-500 font-mono"></span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <div class="bg-zinc-50 rounded-xl border border-zinc-200 p-3">
            <h4 class="text-sm font-bold text-zinc-900 mb-2">Visualizações (detalhe)</h4>
            <div class="h-56 w-full relative">
              <canvas id="eng-chart-views" class="w-full h-full"></canvas>
            </div>
          </div>
          <div class="bg-zinc-50 rounded-xl border border-zinc-200 p-3">
            <h4 class="text-sm font-bold text-zinc-900 mb-2">Impressões</h4>
            <div class="h-56 w-full relative">
              <canvas id="eng-chart-impressions" class="w-full h-full"></canvas>
            </div>
          </div>
          <div class="bg-zinc-50 rounded-xl border border-zinc-200 p-3">
            <h4 class="text-sm font-bold text-zinc-900 mb-2">Cliques WhatsApp</h4>
            <div class="h-56 w-full relative">
              <canvas id="eng-chart-whatsapp" class="w-full h-full"></canvas>
            </div>
          </div>
          <div class="bg-zinc-50 rounded-xl border border-zinc-200 p-3">
            <h4 class="text-sm font-bold text-zinc-900 mb-2">Adicionou Carrinho</h4>
            <div class="h-56 w-full relative">
              <canvas id="eng-chart-cart" class="w-full h-full"></canvas>
            </div>
          </div>
          <div class="bg-zinc-50 rounded-xl border border-zinc-200 p-3">
            <h4 class="text-sm font-bold text-zinc-900 mb-2">Pedidos via WA</h4>
            <div class="h-56 w-full relative">
              <canvas id="eng-chart-orders" class="w-full h-full"></canvas>
            </div>
          </div>
        </div>
      </div>

      <!-- Modal de destaque do gráfico -->
      <div id="eng-chart-modal" class="fixed inset-0 z-50 hidden" role="dialog" aria-modal="true" aria-labelledby="eng-chart-modal-title">
        <div class="absolute inset-0 bg-black/60 backdrop-blur-sm" data-close-chart-modal></div>
        <div class="relative flex items-center justify-center min-h-screen p-4">
          <div class="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col">
            <div class="flex items-center justify-between px-6 py-4 border-b border-zinc-200 shrink-0">
              <h3 id="eng-chart-modal-title" class="text-lg font-bold text-zinc-900"></h3>
              <button type="button" data-close-chart-modal class="w-8 h-8 flex items-center justify-center rounded-full hover:bg-zinc-100 transition text-zinc-500 font-bold" aria-label="Fechar">&times;</button>
            </div>
            <div class="flex-1 p-6 overflow-hidden">
              <div class="h-[60vh] w-full relative">
                <canvas id="eng-chart-modal-canvas" class="w-full h-full"></canvas>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Tabela de ranking -->
      <div class="bg-white rounded-xl border border-zinc-200 shadow-xs overflow-hidden">
        <div class="p-4 border-b border-zinc-200 bg-zinc-50">
          <h3 class="text-lg font-bold text-zinc-900">🏆 Ranking de Produtos</h3>
        </div>
        <div class="overflow-x-auto">
          <table id="eng-table" class="w-full text-sm">
            <caption class="sr-only">Ranking de produtos por período e categoria selecionada</caption>
            <thead class="bg-zinc-50 border-b border-zinc-200 text-[11px] uppercase font-bold text-zinc-500">
              <tr>
                <th scope="col" class="p-3 text-left">Produto</th>
                <th scope="col" class="p-3 text-left">Categoria</th>
                <th scope="col" class="p-3 text-right">Impressões</th>
                <th scope="col" class="p-3 text-right">Views (detalhe)</th>
                <th scope="col" class="p-3 text-right">Cliques WA</th>
                <th scope="col" class="p-3 text-right">Carrinho</th>
                <th scope="col" class="p-3 text-right">Pedidos</th>
                <th scope="col" class="p-3 text-right">CTR %</th>
                <th scope="col" class="p-3 text-right">Última Interação</th>
              </tr>
            </thead>
            <tbody id="eng-table-body">
              <!-- Skeleton da tabela de ranking -->
              <tr class="skeleton-row animate-pulse">
                <td class="p-3"><div class="skeleton-text" style="width:60%"></div></td>
                <td class="p-3"><div class="skeleton-text" style="width:40%"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number" style="width:40%"></div></td>
                <td class="p-3 text-right"><div class="skeleton-text" style="width:50%"></div></td>
              </tr>
              <tr class="skeleton-row animate-pulse">
                <td class="p-3"><div class="skeleton-text" style="width:60%"></div></td>
                <td class="p-3"><div class="skeleton-text" style="width:40%"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number" style="width:40%"></div></td>
                <td class="p-3 text-right"><div class="skeleton-text" style="width:50%"></div></td>
              </tr>
              <tr class="skeleton-row animate-pulse">
                <td class="p-3"><div class="skeleton-text" style="width:60%"></div></td>
                <td class="p-3"><div class="skeleton-text" style="width:40%"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number"></div></td>
                <td class="p-3 text-right"><div class="skeleton-number" style="width:40%"></div></td>
                <td class="p-3 text-right"><div class="skeleton-text" style="width:50%"></div></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderMarkdownView(): string {
  const md = buildMarkdownText();
  return `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-xl border border-zinc-200 shadow-xs flex items-center justify-between">
        <div>
          <h2 class="text-base font-bold text-zinc-900">Catálogo em Markdown</h2>
          <p class="text-xs text-zinc-500">Pronto para exportar, publicar no GitHub, Notion ou WhatsApp</p>
        </div>
        <button id="copy-markdown-btn" class="px-4 py-2 bg-[#0a8754] text-white hover:bg-emerald-700 text-xs font-bold rounded-lg shadow-xs transition">
          📋 Copiar Markdown
        </button>
      </div>

      <div class="bg-zinc-900 text-zinc-100 p-5 rounded-xl font-mono text-xs overflow-x-auto border border-zinc-800 max-h-[600px] leading-relaxed">
        <pre>${escapeHtml(md)}</pre>
      </div>
    </div>
  `;
}

function renderApiView(): string {
  const apiData = catalog.categories.flatMap((cat) =>
    cat.products.filter(isEnabled).map((p) => ({
      id: p.id,
      name: p.name,
      code: p.code,
      price: p.price,
      price_max: p.price_max || null,
      category: cat.id,
      categoryName: cat.name,
      highlights: p.highlights,
      tags: p.tags,
      image: p.image || null,
      sourceUrl: p.sourceUrl || null,
      whatsappOrderUrl: getWhatsAppUrl(p),
      // Dados de custo exclusivos do perfil lojista
      ...(perfil === 'lojista' && p.cost !== undefined
        ? {
            cost: p.cost,
            lucro: Math.round((p.price - p.cost) * 100) / 100,
            margem: p.cost > 0 ? Math.round(((p.price - p.cost) / p.cost) * 100) : 0,
          }
        : {}),
    }))
  );

  const jsonString = JSON.stringify(apiData, null, 2);

  return `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-xl border border-zinc-200 shadow-xs flex items-center justify-between">
        <div>
          <h2 class="text-base font-bold text-zinc-900">API JSON do Catálogo (${apiData.length} itens)</h2>
          <p class="text-xs text-zinc-500">Formato consumível por chatbots (Tidio, ManyChat), apps móveis e automações</p>
        </div>
        <div class="flex gap-2">
          <a href="/catalog-api.json" target="_blank" class="px-3 py-1.5 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 text-xs font-semibold rounded-lg transition">
            🔗 Abrir /catalog-api.json
          </a>
          <button id="copy-json-btn" class="px-4 py-2 bg-[#0a8754] text-white hover:bg-emerald-700 text-xs font-bold rounded-lg shadow-xs transition">
            📋 Copiar JSON
          </button>
        </div>
      </div>

      <div class="bg-zinc-950 text-emerald-400 p-5 rounded-xl font-mono text-xs overflow-x-auto border border-zinc-800 max-h-[600px]">
        <pre>${escapeHtml(jsonString)}</pre>
      </div>
    </div>
  `;
}


// 📄 Pedido: mensagem do WhatsApp ─────────────────────────────────────────────

function deliveryLabel(tipo: 'motoboy' | 'retirada'): string {
  return tipo === 'retirada'
    ? 'Retirada em loja: a partir de 24h após confirmação do pagamento (dias úteis; não conta sábados e domingos), com teste e embalagem. Valor/condições sob consulta.'
    : 'Entrega via motoboy (mesmo dia, taxa a combinar/consultar).';
}

function orderPaymentLabel(): string {
  return 'Pagamento do pedido: PIX (enviar comprovante para confirmação). Dinheiro e cartão (crédito/débito) somente presenciais (in loco), mediante acordo.';
}

function buildOrderMessage(): string | null {
  if (cart.length === 0) {
    showToast('Carrinho vazio — adicione produtos primeiro.');
    return null;
  }
  if (!clientInfo.nome.trim() || !clientInfo.telefone.trim()) {
    showToast('Preencha nome e telefone do cliente.');
    return null;
  }

  const store = catalog.store || {};
  const now = new Date();
  const dateStr = now.toLocaleDateString('pt-BR');
  const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const entregaLabel = deliveryLabel(clientInfo.entrega);
  const pagamentoLabel = orderPaymentLabel();
  const subtotal = cartSubtotal();
  const total = subtotal;

  const waDigits = (store.whatsapp || '').replace(/\D/g, '');
  const pixKey = waDigits ? waDigits : '';

  const lines: string[] = [
    'Novo Pedido — ' + (store.name || 'Loja'),
    '=============================',
    'Pedido: ' + formatOrderNo() + ' · ' + dateStr + ' · ' + timeStr,
    (store.city || 'Manaus/AM') + ' · WhatsApp: ' + formatWhatsAppNumber(store.whatsapp || waDigits) + '',
    '',
    'Itens:',
  ];

  let itemNum = 1;
  for (const it of cart) {
    const found = findProduct(it.id);
    const name = found ? found.product.name : it.id;
    const code = found ? found.product.code : '-';
    const itemTotal = it.price * it.qty;
    lines.push(
      itemNum + '. ' + it.qty + 'x ' + name + ' (' + code + ') — ' + brl(it.price) + ' = ' + brl(itemTotal)
    );
    itemNum++;
  }

  lines.push(
    '=============================',
    'Subtotal: ' + brl(subtotal),
    'Entrega: ' + entregaLabel,
    '*Total: ' + brl(total) + '*',
    'Pagamento: ' + pagamentoLabel,
  );

  if (pixKey) {
    lines.push('   Chave PIX: ' + pixKey);
  }

  lines.push(
    '',
    'Cliente:',
    '   Nome: ' + clientInfo.nome.trim(),
    '   Telefone: ' + clientInfo.telefone.trim(),
  );

  if (clientInfo.bairro.trim()) {
    lines.push('   Endereço/Bairro: ' + clientInfo.bairro.trim());
  }
  if (clientInfo.obs.trim()) {
    lines.push('   Observação: ' + clientInfo.obs.trim());
  }

  const prazo = clientInfo.entrega === 'retirada'
    ? 'Retirada em loja: a partir de 24h após confirmação do pagamento (dias úteis).'
    : 'Entrega prevista para hoje, até 20h (motoboy — taxa a combinar).';
  lines.push(
    '',
    'Prazo: ' + prazo,
    '',
    'Garantia/Troca: ' + (store.warranty || 'Conforme garantia legal e política da loja. Teste o produto na entrega.'),
    '',
    '=============================',
    'Pode confirmar a disponibilidade, as condições de entrega/retirada e os dados para pagamento via PIX?',
  );

  return lines.join('\n');
}


// ── Helpers de formatação (telefone e CEP) ────────────────────────────────────

function formatPhone(raw: string): string {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return raw || '-';
}

function formatCep(raw: string): string {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 8) return `${d.slice(0, 5)}-${d.slice(5)}`;
  return raw || '-';
}

// ── Relatório do pedido (impressão A4) ─────────────────────────────────────────
// Design inspirado no modelo Jotform "Recibo de Entrega"
// Cores: #f16351 coral (destaque), #60d3ef ciano (secundário), #04052d marinho (texto)

function buildOrderReportInner(): string {
  const store = catalog.store || {};
  const now = new Date();
  const dateStr = `${now.toLocaleDateString('pt-BR')} às ${now.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
  const entregaTipo = clientInfo.entrega;
  const entregaCurto = entregaTipo === 'retirada' ? 'Retirada em loja' : 'Entrega (motoboy)';
  const pagamentoCurto = clientInfo.entrega === 'retirada' ? 'Pagamento na retirada' : 'PIX';
  const deliveryFee = clientInfo.deliveryFee || 0;
  const deliveryLabel = deliveryFee > 0 ? `Taxa de entrega: ${brl(deliveryFee)}` : 'Taxa de entrega: a combinar';

  const rows = cart
    .map((it) => {
      const found = findProduct(it.id);
      const name = found ? found.product.name : `${it.id} (fora do catálogo)`;
      const code = found ? found.product.code : '-';
      return `
        <tr>
          <td class="p-2 border-b border-zinc-100 text-zinc-900">${escapeHtml(name)}</td>
          <td class="p-2 border-b border-zinc-100 text-center text-[10px] text-zinc-500">${escapeHtml(code)}</td>
          <td class="p-2 border-b border-zinc-100 text-center">${it.qty}</td>
          <td class="p-2 border-b border-zinc-100 text-right">${brl(it.price)}</td>
          <td class="p-2 border-b border-zinc-100 text-right font-semibold">${brl(it.price * it.qty)}</td>
        </tr>`;
    })
    .join('');

  const subtotal = cartSubtotal();
  const total = subtotal + deliveryFee;

  const clienteNome = escapeHtml(clientInfo.nome.trim());
  const clienteTelefone = formatPhone(clientInfo.telefone);
  const clienteCep = formatCep(clientInfo.bairro || '');
  const clienteEndereco = escapeHtml(clientInfo.bairro.trim());
  const clienteObs = escapeHtml(clientInfo.obs.trim());

  return `
    <div class="max-w-[190mm] mx-auto text-[#04052d]">
      <!-- Cabeçalho -->
      <div class="flex items-start justify-between gap-4 border-b-[6px] border-[#f16351] pb-3 mb-5">
        <div class="flex items-start gap-3">
          <img src="/images/Loja_img.png" alt="" class="h-10 w-auto rounded-sm object-contain border border-[#f16351]/40 shadow-sm" onerror="this.remove()" />
          <div>
            <div class="text-xl font-black leading-none text-[#04052d]">${escapeHtml(store.name || '[Nome da Loja]')}</div>
            <div class="text-[9px] text-zinc-500 mt-0.5 uppercase tracking-wider">Eletrônicos • ${escapeHtml(store.city || 'Manaus/AM')}</div>
          </div>
        </div>
        <div class="text-right">
          <div class="text-lg font-bold text-[#04052d] leading-none">RECIBO DE ENTREGA</div>
          <div class="flex items-center gap-2 mt-1">
            <div class="w-6 h-6 rounded-full bg-[#60d3ef]/20 flex items-center justify-center text-[8px] font-bold text-[#04052d]">#</div>
            <div class="text-sm font-bold text-[#04052d]">${escapeHtml(formatOrderNo())}</div>
          </div>
          <div class="text-[9px] text-zinc-500 mt-1">${dateStr}</div>
        </div>
      </div>

      <!-- Dados do cliente (grid 2 colunas) -->
      <div class="grid grid-cols-2 gap-x-5 gap-y-3 mb-5">
        <div class="border border-zinc-200 rounded-lg p-3">
          <div class="text-[9px] uppercase font-bold text-zinc-500 mb-1.5">Nome</div>
          <div class="text-base font-semibold text-[#04052d]">${clienteNome || '-'}</div>
        </div>
        <div class="border border-zinc-200 rounded-lg p-3">
          <div class="text-[9px] uppercase font-bold text-zinc-500 mb-1.5">Telefone</div>
          <div class="text-base font-semibold text-[#04052d]">${clienteTelefone}</div>
        </div>
        <div class="border border-zinc-200 rounded-lg p-3">
          <div class="text-[9px] uppercase font-bold text-zinc-500 mb-1.5">CEP</div>
          <div class="text-base font-semibold text-[#04052d]">${clienteCep}</div>
        </div>
        <div class="border border-zinc-200 rounded-lg p-3 col-span-2">
          <div class="text-[9px] uppercase font-bold text-zinc-500 mb-1.5">Endereço / Bairro</div>
          <div class="text-base text-[#04052d]">${clienteEndereco || '-'}</div>
        </div>
        ${clienteObs ? `
        <div class="border border-zinc-200 rounded-lg p-3 col-span-2">
          <div class="text-[9px] uppercase font-bold text-zinc-500 mb-1.5">Observações</div>
          <div class="text-base text-[#04052d]">${clienteObs.replace(/\n/g, '<br>')}</div>
        </div>
        ` : ''}
      </div>

      <!-- Itens do pedido -->
      <table class="w-full mb-5 border-collapse text-sm">
        <thead>
          <tr class="bg-[#f16351] text-white text-[9px] uppercase tracking-wider">
            <th class="p-2.5 text-left">Produto</th>
            <th class="p-2.5 text-left text-[8px]">Código</th>
            <th class="p-2.5 text-center text-[8px]">Qtd</th>
            <th class="p-2.5 text-right text-[8px]">Unitário</th>
            <th class="p-2.5 text-right text-[8px]">Subtotal</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>

      <!-- Totais alinhados à direita -->
      <table class="w-full mt-1 text-right">
        <tbody>
          <tr>
            <td class="text-[9px] text-zinc-500 uppercase py-0.5">Subtotal</td>
            <td class="text-base font-semibold text-[#04052d] py-0.5">${brl(subtotal)}</td>
          </tr>
          ${deliveryFee > 0 ? `
          <tr>
            <td class="text-[9px] text-[#04052d]/80 uppercase py-0.5">Taxa de entrega</td>
            <td class="text-base font-semibold text-[#04052d] py-0.5">${brl(deliveryFee)}</td>
          </tr>
          ` : ''}
          <tr class="border-t border-[#f16351]/30 pt-1">
            <td class="text-sm font-black text-[#04052d] py-1">Total a pagar</td>
            <td class="text-lg font-black text-[#f16351] py-1">${brl(total)}</td>
          </tr>
        </tbody>
      </table>

      <!-- Rodapé: Garantia (apenas texto, já vem com o rótulo) + WhatsApp -->
      <div class="mt-6 border-t border-zinc-200 pt-3">
        <div class="text-xs text-[#04052d] leading-relaxed">${escapeHtml(store.warranty || 'Garantia: conforme garantia legal e política da loja.')}</div>
        <div class="border-t border-[#f16351] pt-2 mt-3 text-center text-[9px] text-zinc-500 uppercase tracking-wider">
          WhatsApp: ${escapeHtml(formatWhatsAppNumber(store.whatsapp))} • Recibo gerado em ${dateStr}
        </div>
      </div>
    </div>
  `;
}

// ── Drawer lateral do carrinho ───────────────────────────────────────────────

function renderCartDrawer(): string {
  if (!cartOpen) return '';

  const count = cartCount();

  if (cart.length === 0) {
    return `
      <div id="cart-overlay" class="fixed inset-0 bg-black/50 z-40 cart-drawer-overlay print:hidden"></div>
      <aside id="cart-drawer" class="fixed top-0 right-0 h-full w-full sm:w-[430px] bg-white z-50 shadow-2xl flex flex-col cart-drawer-panel print:hidden" role="dialog" aria-modal="true" aria-label="Carrinho de compras">
        <div class="flex items-center justify-between px-4 py-3 bg-[#0a8754] text-white shrink-0">
          <h2 class="font-bold text-sm flex items-center gap-2">
            🛒 Carrinho
            <span class="bg-white/20 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">vazio</span>
          </h2>
          <button type="button" data-close-cart class="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/20 transition font-bold" aria-label="Fechar carrinho">✕</button>
        </div>
        <div id="cart-drawer-body" class="flex-1 overflow-y-auto p-4">
          <div class="text-center py-10 px-4">
            <p class="text-4xl mb-3" aria-hidden="true">🛒</p>
            <p class="font-bold text-zinc-800">Seu carrinho está vazio</p>
            <p class="text-sm text-zinc-500 mt-1">Adicione produtos do catálogo para montar seu pedido.</p>
            <button type="button" data-close-cart class="mt-4 px-4 py-2 bg-[#0a8754] text-white text-xs font-bold rounded-lg hover:bg-emerald-700 transition">
              Continuar comprando
            </button>
          </div>
        </div>
      </aside>
    `;
  }

  const items = cart
    .map((it) => {
      const found = findProduct(it.id);
      const p = found?.product;
      const name = p ? p.name : `${it.id}`;
      const code = p ? p.code : '';
      const icon = found ? found.category.icon : '📦';
      const img = p?.image
        ? `<img src="${escapeHtml(p.image)}" alt="" class="absolute inset-0 w-full h-full object-contain p-1.5" onerror="this.remove()" />`
        : '';
      return `
        <div class="flex gap-3 p-2.5 border border-zinc-200 rounded-lg bg-white">
          <div class="relative w-14 h-14 shrink-0 bg-zinc-50 rounded-md flex items-center justify-center overflow-hidden">
            <span class="text-xl opacity-60">${icon}</span>
            ${img}
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="text-sm font-bold text-zinc-900 leading-tight">${escapeHtml(name)}</p>
                ${
                  code
                    ? `<p class="text-[11px] text-zinc-500 font-mono mt-0.5">${escapeHtml(code)}</p>`
                    : `<p class="text-[11px] text-amber-600 mt-0.5">Produto fora do catálogo</p>`
                }
              </div>
              <button type="button" data-cart-remove="${it.id}" class="text-zinc-400 hover:text-red-600 text-sm shrink-0" aria-label="Remover item">✕</button>
            </div>
            <div class="flex items-center justify-between mt-2">
              <div class="flex items-center border border-zinc-200 rounded-md">
                <button type="button" data-cart-dec="${it.id}" class="w-7 h-7 flex items-center justify-center text-zinc-600 hover:bg-zinc-100 rounded-l-md font-bold disabled:opacity-40 disabled:cursor-not-allowed" ${it.qty <= 1 ? 'disabled' : ''}>−</button>
                <span class="w-7 text-center text-sm font-bold text-zinc-900">${it.qty}</span>
                <button type="button" data-cart-inc="${it.id}" class="w-7 h-7 flex items-center justify-center text-zinc-600 hover:bg-zinc-100 rounded-r-md font-bold disabled:opacity-40 disabled:cursor-not-allowed" ${it.qty >= 99 ? 'disabled' : ''}>+</button>
              </div>
              <div class="text-right">
                <span class="text-sm font-black text-[#0a8754]">${brl(it.price * it.qty)}</span>
                <span class="block text-[10px] text-zinc-400">${brl(it.price)} un.</span>
              </div>
            </div>
          </div>
        </div>`;
    })
    .join('');

  const fieldClass =
    'w-full border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-900 focus:outline-none focus:ring-2 focus:ring-[#0a8754] focus:border-[#0a8754]';

  return `
    <div id="cart-overlay" class="fixed inset-0 bg-black/50 z-40 cart-drawer-overlay print:hidden"></div>
    <aside id="cart-drawer" class="fixed top-0 right-0 h-full w-full sm:w-[430px] bg-white z-50 shadow-2xl flex flex-col cart-drawer-panel print:hidden" role="dialog" aria-modal="true" aria-label="Carrinho de compras">
      <div class="flex items-center justify-between px-4 py-3 bg-[#0a8754] text-white shrink-0">
        <h2 class="font-bold text-sm flex items-center gap-2">
          🛒 Carrinho
          <span class="bg-white/20 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">${count} ${count === 1 ? 'item' : 'itens'}</span>
        </h2>
        <button type="button" data-close-cart class="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/20 transition font-bold" aria-label="Fechar carrinho">✕</button>
      </div>

      <div id="cart-drawer-body" class="flex-1 overflow-y-auto p-4 space-y-4">
        <!-- Itens -->
        <div class="space-y-2.5">${items}</div>

        <!-- Totais -->
        <div class="bg-emerald-50 border border-emerald-200 rounded-lg p-3 space-y-1.5 text-sm">
          <div class="flex justify-between items-baseline">
            <span class="text-zinc-600 font-medium">Subtotal (${count} ${count === 1 ? 'item' : 'itens'})</span>
            <strong class="text-lg font-black text-zinc-900">${brl(cartSubtotal())}</strong>
          </div>
          <div class="text-xs text-zinc-500 border-t border-emerald-200 pt-1.5 space-y-1">
            <div class="flex justify-between gap-2"><span>Entrega/Retirada</span><span class="text-right">Taxa/condições a consultar conforme modalidade</span></div>
            <div class="flex justify-between gap-2"><span>Pagamento do pedido</span><span class="text-right font-semibold text-emerald-700">PIX (comprovante para confirmação)</span></div>
          </div>
        </div>

        <!-- Formulário do cliente -->
        <div class="border border-zinc-200 rounded-lg p-3 space-y-3 bg-zinc-50">
          <div class="flex items-center justify-between">
            <h3 class="text-xs font-black uppercase text-zinc-500">Dados do cliente</h3>
            <span class="text-[10px] text-zinc-400">salvos automaticamente</span>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="block text-[11px] font-semibold text-zinc-600 mb-1" for="client-nome">Nome *</label>
              <input id="client-nome" type="text" value="${escapeHtml(clientInfo.nome)}" placeholder="Nome completo" class="${fieldClass}" />
            </div>
            <div>
              <label class="block text-[11px] font-semibold text-zinc-600 mb-1" for="client-telefone">Telefone *</label>
              <input id="client-telefone" type="tel" value="${escapeHtml(clientInfo.telefone)}" placeholder="(92) 9xxxx-xxxx" class="${fieldClass}" />
            </div>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-zinc-600 mb-1" for="client-bairro">Bairro / Endereço</label>
            <input id="client-bairro" type="text" value="${escapeHtml(clientInfo.bairro)}" placeholder="Bairro, rua e número" class="${fieldClass}" />
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-zinc-600 mb-1" for="client-delivery-fee">Taxa de entrega (R$)</label>
            <input id="client-delivery-fee" type="text" value="${clientInfo.deliveryFee > 0 ? clientInfo.deliveryFee.toFixed(2) : ''}" placeholder="0,00" class="${fieldClass}" />
            <p class="mt-1 text-[11px] text-zinc-500">Somente para entrega via motoboy.</p>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-zinc-600 mb-1" for="client-entrega">Entrega/Retirada</label>
            <select id="client-entrega" class="${fieldClass}">
              <option value="motoboy" ${clientInfo.entrega !== 'retirada' ? 'selected' : ''}>Entrega via motoboy (mesmo dia, taxa a combinar/consultar)</option>
              <option value="retirada" ${clientInfo.entrega === 'retirada' ? 'selected' : ''}>Retirada em loja — a partir de 24h após confirmação do pagamento (dias úteis; não conta sáb. e dom.), com teste e embalagem</option>
            </select>
            <p class="mt-1 text-[11px] text-zinc-500">Retirada: valor/condições sob consulta. O prazo conta a partir da confirmação do pagamento (PIX), sem contar sábados e domingos, para teste e embalagem.</p>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-zinc-600 mb-1">Pagamento do pedido (plataforma)</label>
            <div class="w-full border border-emerald-200 rounded-lg px-3 py-2 text-sm bg-emerald-50 text-emerald-900 font-medium">PIX — envie o comprovante para confirmação</div>
            <p class="mt-1 text-[11px] text-zinc-500">Dinheiro e cartão (crédito/débito) são aceitos somente presencialmente (in loco), mediante acordo prévio.</p>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-zinc-600 mb-1" for="client-obs">Observações</label>
            <textarea id="client-obs" rows="2" placeholder="Cor desejada, horário, referência..." class="${fieldClass} resize-none">${escapeHtml(clientInfo.obs)}</textarea>
          </div>
        </div>
      </div>

      <!-- Ações -->
      <div class="border-t border-zinc-200 p-3 space-y-2 bg-zinc-50 shrink-0">
        ${perfil === 'cliente' ? `
        <button type="button" id="cart-send-wa" class="w-full inline-flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#20ba5a] text-white font-bold py-2.5 px-4 rounded-lg text-sm shadow-xs transition">
          <img src="images/Loja_img.png" alt="" class="w-4 h-4 rounded-full object-cover" onerror="this.remove()" />
          <span>Enviar pedido no WhatsApp</span>
        </button>
        ` : ''}
        <div class="grid grid-cols-2 gap-2">
          <button type="button" id="cart-print-pdf" class="inline-flex items-center justify-center gap-1.5 bg-[#0a8754] hover:bg-emerald-700 text-white font-bold py-2.5 px-3 rounded-lg text-xs shadow-xs transition">
            📄 Gerar PDF
          </button>
          <button type="button" id="cart-copy" class="inline-flex items-center justify-center gap-1.5 bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-300 font-bold py-2.5 px-3 rounded-lg text-xs transition">
            📋 Copiar resumo
          </button>
        </div>
        <button type="button" id="cart-clear" class="w-full text-red-600 hover:text-red-700 hover:bg-red-50 text-xs font-semibold py-1.5 rounded-lg transition">
          🗑 Esvaziar carrinho
        </button>
      </div>
    </aside>
  `;
}

// Salva o campo sem re-render (preserva o foco do usuário)
function bindClientField(id: string, apply: (value: string) => void): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('input', () => {
    apply((el as HTMLInputElement).value);
    saveJson(CLIENT_KEY, clientInfo);
  });
}

// ── Drawer lateral de detalhes do produto ────────────────────────────────────

function renderProductDrawer(): string {
  if (!detailOpen || !detailProductId) return '';

  const found = findProduct(detailProductId);
  if (!found) return '';

  const { category, product: p } = found;
  const isKit = (p.tags || []).includes('kit');
  const isTop = (p.tags || []).includes('mais-vendido');
  const cost = p.cost ?? 0;
  const margin = cost > 0 ? Math.round(((p.price - cost) / cost) * 100) : 0;
  const profit = p.price - cost;

  const tagsHtml = (p.tags || []).length
    ? `<div class="flex flex-wrap gap-1.5">${(p.tags || [])
        .map(
          (t) =>
            `<span class="bg-zinc-100 text-zinc-700 text-[11px] font-semibold px-2 py-0.5 rounded">${escapeHtml(t)}</span>`
        )
        .join('')}</div>`
    : '<span class="text-xs text-zinc-400">Sem tags</span>';

  const highlightsHtml = (p.highlights || []).length
    ? `<ul class="text-sm text-zinc-700 space-y-2">${(p.highlights || [])
        .map(
          (h) => `
        <li class="flex items-start gap-2">
          <span class="text-emerald-600 mt-0.5 font-bold">✓</span>
          <span>${escapeHtml(h)}</span>
        </li>`
        )
        .join('')}</ul>`
    : '<p class="text-sm text-zinc-500">Sem destaques informados.</p>';

  return `
    <div id="product-detail-overlay" class="fixed inset-0 bg-black/50 z-40 cart-drawer-overlay print:hidden"></div>
    <aside id="product-detail-drawer" class="fixed top-0 right-0 h-full w-full sm:w-[430px] bg-white z-50 shadow-2xl flex flex-col cart-drawer-panel print:hidden" role="dialog" aria-modal="true" aria-label="Detalhes do produto">
      <div class="flex items-center justify-between px-4 py-3 bg-[#0a8754] text-white shrink-0">
        <h2 class="font-bold text-sm flex items-center gap-2">
          <span>${category.icon}</span>
          <span>Detalhes do produto</span>
        </h2>
        <button type="button" data-close-product-detail class="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/20 transition font-bold" aria-label="Fechar detalhes">✕</button>
      </div>

      <div id="product-detail-body" class="flex-1 overflow-y-auto p-4 space-y-4">
        <div class="bg-zinc-50 border border-zinc-200 rounded-xl overflow-hidden">
          <div class="relative h-56 flex items-center justify-center bg-white">
            <span class="text-6xl opacity-30 select-none">${category.icon}</span>
            ${
              p.image
                ? `<img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" class="absolute inset-0 w-full h-full object-contain p-4" onerror="this.remove()" />`
                : ''
            }
          </div>
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded">${category.icon} ${escapeHtml(category.name)}</span>
            <div class="flex gap-1">
              ${isTop ? '<span class="bg-amber-100 text-amber-800 text-[10px] font-bold px-1.5 py-0.5 rounded">🔥 TOP</span>' : ''}
              ${isKit ? '<span class="bg-orange-100 text-orange-800 text-[10px] font-bold px-1.5 py-0.5 rounded">🎁 KIT</span>' : ''}
            </div>
          </div>
          <h3 class="text-xl font-black text-zinc-900 leading-tight">${escapeHtml(p.name)}</h3>
          <p><span class="font-mono text-xs tracking-wide text-zinc-500 bg-zinc-100 px-2 py-0.5 rounded">Cód ${escapeHtml(p.code)}</span></p>
        </div>

        <div class="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
          <div class="flex items-baseline justify-between">
            <span class="text-xs text-zinc-500 font-mono">à vista</span>
            <div class="text-right">
              <span class="display-text text-2xl tabular-nums text-[#0a8754]">${brl(p.price)}</span>
              ${
                p.price_max && p.price_max > p.price
                  ? `<span class="block text-xs text-zinc-500 tabular-nums">até ${brl(p.price_max)}</span>`
                  : ''
              }
            </div>
          </div>
          ${
            perfil === 'lojista' && showCostMargins
              ? `
            <div class="mt-3 pt-3 border-t border-emerald-200 grid grid-cols-3 gap-2 text-center text-xs font-mono">
              <div><span class="block text-[10px] uppercase text-zinc-500">Custo</span><span class="font-semibold text-zinc-800">${brl(p.cost)}</span></div>
              <div><span class="block text-[10px] uppercase text-zinc-500">Lucro</span><span class="font-semibold text-emerald-700">${brl(profit)}</span></div>
              <div><span class="block text-[10px] uppercase text-zinc-500">Margem</span><span class="font-bold text-indigo-700">${margin}%</span></div>
            </div>`
              : ''
          }
        </div>

        <div>
          <h4 class="text-xs font-black uppercase text-zinc-500 mb-2">Destaques</h4>
          ${highlightsHtml}
        </div>

        <div>
          <h4 class="text-xs font-black uppercase text-zinc-500 mb-2">Tags</h4>
          ${tagsHtml}
        </div>
      </div>

      ${perfil === 'cliente' ? `
      <div class="border-t border-zinc-200 p-3 space-y-2 bg-zinc-50 shrink-0">
        <button type="button"
                data-add-to-cart="${p.id}"
                class="w-full inline-flex items-center justify-center gap-2 bg-[#0a8754] hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-lg text-sm shadow-xs transition">
          <span>🛒 Adicionar no carrinho</span>
        </button>
        <a href="${getWhatsAppUrl(p)}" target="_blank" rel="noopener"
           data-track-wa="${p.id}"
           class="w-full inline-flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#20ba5a] text-white font-bold py-2.5 px-4 rounded-lg text-sm shadow-xs transition">
          <img src="images/Loja_img.png" alt="" class="w-4 h-4 rounded-full object-cover" onerror="this.remove()" />
          <span>Falar no WhatsApp</span>
        </a>
      </div>
      ` : ''}
    </aside>
  `;
}


async function openProductModal(editId?: string | null) {
  productModalOpen = true;
  productModalTab = 'geral';
  productModalEditingId = editId || null;
  if (editId) {
    const found = findProduct(editId);
    const p = found?.product;
    const staticActive = p ? p.enabled !== false : false;
    productModalData = p
      ? { ...p, category_id: found?.category.id, requested_active: staticActive, currently_active: staticActive }
      : {};
  } else {
    productModalData = { name: '', code: '', category_id: catalog.categories[0]?.id || '', cost: 0, price: 0, price_max: 0, qty_on_hand: 0, track_stock: true, highlights: [], tags: [], image_url: '', status: 'draft' };
  }
  renderApp();

  // O bundle do lojista é estático — busca o status real no Supabase.
  if (!editId) return;
  try {
    const res = await fetch(`/api/admin/products/${encodeURIComponent(editId)}`, {
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) return;
    const live = await res.json();
    // Ignora se o modal foi fechado/trocado durante o fetch
    if (!productModalOpen || productModalEditingId !== editId) return;
    const liveActive = live.status === 'active' && live.visible_to_client !== false;
    productModalData.requested_active = liveActive;
    productModalData.currently_active = liveActive;
    // Atualiza só o toggle, sem re-renderizar (preserva o que o usuário já digitou)
    const activeEl = document.getElementById('pm-active') as HTMLInputElement | null;
    if (activeEl) {
      activeEl.checked = liveActive;
      const label = document.getElementById('pm-active-label');
      if (label) label.textContent = liveActive ? 'Ativo' : 'Inativo';
    }
  } catch (err) {
    console.warn('[ProductModal] Não foi possível obter o status atual:', err);
  }
}

function closeProductModal() {
  productModalOpen = false;
  productModalEditingId = null;
  productModalData = {};
  renderApp();
}

function renderProductModal(): string {
  if (!productModalOpen) return '';
  const d = productModalData || {};
  const isEdit = !!productModalEditingId;
  const tabBtn = (id: string, label: string) => `
    <button type="button" data-pm-tab="${id}" class="px-4 py-2 text-sm font-bold rounded-lg transition ${productModalTab === id ? 'bg-[#0a8754] text-white' : 'bg-white text-zinc-700 hover:bg-zinc-50 border border-zinc-200'}">${label}</button>`;
  const field = (label: string, input: string) => `<div><label class="block text-[11px] font-semibold text-zinc-600 mb-1">${label}</label>${input}</div>`;
  const inputCls = 'w-full border border-zinc-300 rounded-lg px-3 py-2 text-sm bg-white text-zinc-900 focus:outline-none focus:ring-2 focus:ring-[#0a8754]';

  let body = '';
  if (productModalTab === 'geral') {
    const catOpts = catalog.categories.map((c) => `<option value="${c.id}" ${d.category_id === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
    const activeNow = d.requested_active !== false;
    body = `
      ${field('Nome', `<input id="pm-name" type="text" value="${escapeHtml(d.name || '')}" class="${inputCls}" />`)}
      ${field('Código', `<input id="pm-code" type="text" value="${escapeHtml(d.code || '')}" class="${inputCls}" />`)}
      ${field('Categoria', `<select id="pm-category" class="${inputCls}">${catOpts}</select>`)}
      ${isEdit ? `
        <div class="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
          <div class="flex items-start justify-between gap-3">
            <div>
              <p class="text-sm font-semibold text-zinc-900">Ativo na vitrine</p>
              <p class="text-[11px] text-zinc-500 leading-snug">Ativar/desativar será enviado ao prestador para aprovação.</p>
            </div>
            <label class="inline-flex items-center gap-2 cursor-pointer shrink-0">
              <input id="pm-active" type="checkbox" class="w-4 h-4 accent-[#0a8754]" ${activeNow ? 'checked' : ''} />
              <span id="pm-active-label" class="text-xs font-bold text-zinc-700">${activeNow ? 'Ativo' : 'Inativo'}</span>
            </label>
          </div>
        </div>
      ` : `<p class="text-[11px] text-zinc-500 leading-snug">Novo produto será enviado ao prestador para aprovação antes de aparecer na vitrine.</p>`}
    `;
  } else if (productModalTab === 'comercial') {
    body = `
      ${field('Custo', `<input id="pm-cost" type="number" step="0.01" value="${d.cost ?? 0}" class="${inputCls}" />`)}
      ${field('Preço', `<input id="pm-price" type="number" step="0.01" value="${d.price ?? 0}" class="${inputCls}" />`)}
      ${field('Preço Máximo', `<input id="pm-price-max" type="number" step="0.01" value="${d.price_max ?? 0}" class="${inputCls}" />`)}
    `;
  } else if (productModalTab === 'estoque') {
    body = `
      ${field('Qtd em estoque', `<input id="pm-qty" type="number" value="${d.qty_on_hand ?? 0}" class="${inputCls}" />`)}
      <div class="flex items-center gap-2">
        <input id="pm-track" type="checkbox" ${d.track_stock ? 'checked' : ''} />
        <label for="pm-track" class="text-sm text-zinc-700">Controlar estoque</label>
      </div>
    `;
  } else {
    body = `
      ${field('URL da imagem', `<input id="pm-image" type="text" value="${escapeHtml(d.image_url || d.image || '')}" class="${inputCls}" />`)}
      ${field('Destaques (vírgula)', `<input id="pm-highlights" type="text" value="${escapeHtml((d.highlights || []).join(', '))}" class="${inputCls}" />`)}
      ${field('Tags (vírgula)', `<input id="pm-tags" type="text" value="${escapeHtml((d.tags || []).join(', '))}" class="${inputCls}" />`)}
    `;
  }

  return `
    <div class="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div class="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
        <div class="px-5 py-4 border-b border-zinc-100 flex items-center justify-between">
          <h3 class="text-lg font-bold text-zinc-900">${isEdit ? 'Editar Produto' : 'Novo Produto'}</h3>
          <button type="button" data-pm-close class="text-zinc-400 hover:text-zinc-700 font-bold">✕</button>
        </div>
        <div class="p-5 space-y-4">
          <div class="flex gap-2 flex-wrap">${tabBtn('geral','Geral')}${tabBtn('comercial','Comercial')}${tabBtn('estoque','Estoque')}${tabBtn('midia','Mídia')}</div>
          <div class="space-y-3">${body}</div>
        </div>
        <div class="px-5 py-4 border-t border-zinc-100 flex items-center justify-end gap-2 bg-zinc-50">
          <button type="button" data-pm-cancel class="px-4 py-2 text-sm font-semibold text-zinc-600 hover:text-zinc-900">Cancelar</button>
          <button type="button" data-pm-save class="px-4 py-2 text-sm font-bold text-white bg-[#0a8754] hover:bg-emerald-700 rounded-lg shadow-sm">${isEdit ? 'Salvar' : 'Criar'}</button>
        </div>
      </div>
    </div>
  `;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const pushField = () => { row.push(field); field = ''; };
  const pushRow = () => { if (row.length) rows.push(row); row = []; };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') pushField();
      else if (c === '\n') { pushField(); pushRow(); }
      else if (c === '\r') { /* skip */ }
      else field += c;
    }
    i++;
  }
  if (field !== '' || row.length > 0) { pushField(); if (row.length > 0) pushRow(); }
  return rows;
}

function mapCsvRow(obj: Record<string, string>): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (obj.id) p.id = obj.id; else p.id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now());
  if (obj.code) p.code = obj.code;
  if (obj.name) p.name = obj.name;
  if (obj.category_id) p.category_id = obj.category_id;
  if (obj.cost !== undefined && obj.cost !== '') p.cost = parseFloat(obj.cost);
  if (obj.price !== undefined && obj.price !== '') p.price = parseFloat(obj.price);
  if (obj.price_max !== undefined && obj.price_max !== '') p.price_max = parseFloat(obj.price_max);
  if (obj.status) p.status = obj.status;
  if (obj.visible_to_client !== undefined && obj.visible_to_client !== '') {
    p.visible_to_client = obj.visible_to_client === 'true' || obj.visible_to_client === '1';
  }
  return p;
}

function attachEventListeners() {
  // Carregar histórico apenas uma vez (não a cada render)
  if (!historyLoadedOnce) loadPublicationHistory({ reRender: true });

  // DataTable (Vitrine lojista)
  const dtSearch = document.getElementById('dt-search') as HTMLInputElement | null;
  if (dtSearch) {
    dtSearch.addEventListener('input', (e) => {
      catalogDtSearch = (e.target as HTMLInputElement).value;
      catalogDtPage = 1;
      renderApp();
      const ns = document.getElementById('dt-search') as HTMLInputElement | null;
      if (ns) { ns.focus(); ns.setSelectionRange(ns.value.length, ns.value.length); }
    });
  }
  const dtCat = document.getElementById('dt-category') as HTMLSelectElement | null;
  if (dtCat) {
    dtCat.addEventListener('change', (e) => {
      catalogDtCategory = (e.target as HTMLSelectElement).value;
      catalogDtPage = 1;
      renderApp();
    });
  }
  const dtStatus = document.getElementById('dt-status') as HTMLSelectElement | null;
  if (dtStatus) {
    dtStatus.addEventListener('change', (e) => {
      catalogDtStatus = (e.target as HTMLSelectElement).value;
      catalogDtPage = 1;
      renderApp();
    });
  }
  document.querySelectorAll<HTMLElement>('[data-dt-sort]').forEach((el) => {
    el.addEventListener('click', () => {
      const col = el.dataset.dtSort as any;
      if (catalogDtSortCol === col) {
        catalogDtSortDir = catalogDtSortDir === 'asc' ? 'desc' : 'asc';
      } else {
        catalogDtSortCol = col;
        catalogDtSortDir = 'asc';
      }
      renderApp();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-dt-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = parseInt(btn.dataset.dtPage || '1', 10);
      if (!isNaN(p)) { catalogDtPage = p; renderApp(); }
    });
  });

  // Soft delete (Desativar) via API — agora com modal padrão do projeto
  document.querySelectorAll<HTMLButtonElement>('[data-dt-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.dtToggle || '';
      if (!id) return;
      let product = null;
      for (const cat of catalog.categories) {
        const p = cat.products.find((x) => x.id === id);
        if (p) { product = p; break; }
      }
      if (!product) return;
      const isActive = product.enabled !== false;
      openProductToggleConfirm(id, isActive, product.name);
    });
  });

  // ── Inline edit (preço, custo, nome) ──
  document.querySelectorAll<HTMLElement>('[data-inline-edit]').forEach((cell) => {
    cell.addEventListener('click', (e) => {
      e.stopPropagation();
      const field = cell.dataset.inlineEdit as 'name' | 'price' | 'cost';
      const pid = cell.dataset.productId || '';
      const found = findProduct(pid);
      if (!found) return;
      const current = field === 'name' ? found.product.name : (field === 'price' ? found.product.price : (found.product.cost ?? 0));
      const input = document.createElement('input');
      input.type = field === 'name' ? 'text' : 'number';
      input.step = '0.01';
      input.value = String(current ?? '');
      input.className = 'w-full border border-emerald-400 rounded px-1 py-0.5 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500';
      const status = document.createElement('span');
      status.className = 'ml-1 text-[10px]';
      cell.innerHTML = '';
      cell.appendChild(input);
      cell.appendChild(status);
      input.focus();
      input.select();

      const cancel = () => renderApp();
      const save = async () => {
        const raw = input.value.trim();
        const value = field === 'name' ? raw : parseFloat(raw);
        if (field !== 'name' && isNaN(value as number)) { status.textContent = '✗'; status.className = 'ml-1 text-[10px] text-red-600'; return; }
        status.textContent = '…';
        status.className = 'ml-1 text-[10px] text-zinc-500';
        input.disabled = true;
        try {
          const res = await fetch(`/api/admin/products/${pid}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [field]: value }),
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          // Atualiza estado local
          if (field === 'name') found.product.name = raw;
          else if (field === 'price') found.product.price = value as number;
          else found.product.cost = value as number;
          status.textContent = '✓';
          status.className = 'ml-1 text-[10px] text-emerald-600';
          setTimeout(() => renderApp(), 400);
        } catch (err) {
          status.textContent = '✗';
          status.className = 'ml-1 text-[10px] text-red-600';
          input.disabled = false;
        }
      };

      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); save(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
      });
      input.addEventListener('blur', () => {
        // Salva ao perder foco apenas se valor mudou
        const newVal = field === 'name' ? input.value.trim() : parseFloat(input.value);
        if (newVal !== current) save();
        else cancel();
      });
    });
  });

  // Tabs
  document.querySelectorAll<HTMLElement>('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab as any;
      renderApp();
      // Carrega solicitações ao entrar na aba do prestador
      if (perfil === 'prestador' && activeTab === 'solicitacoes') {
        loadSolicitacoesPendentes();
      }
      // Recarrega histórico e re-renderiza ao entrar na aba Histórico
      if (activeTab === 'historico') {
        loadPublicationHistory({ reRender: true });
      }
    });
  });

  // ── Prestador: Bulk Import ──
  const bulkFileInput = document.getElementById('bulk-csv-file') as HTMLInputElement | null;
  const bulkPreview = document.getElementById('bulk-preview') as HTMLDivElement | null;
  const bulkPreviewBody = document.getElementById('bulk-preview-body') as HTMLTableSectionElement | null;
  const bulkPreviewCount = document.getElementById('bulk-preview-count') as HTMLParagraphElement | null;
  const bulkImportBtn = document.getElementById('bulk-import-btn') as HTMLButtonElement | null;
  const bulkResult = document.getElementById('bulk-result') as HTMLDivElement | null;
  const bulkCategorySelect = document.getElementById('bulk-category-select') as HTMLSelectElement | null;

  let bulkParsedRows: any[] = [];

  if (bulkFileInput && bulkPreview && bulkPreviewBody && bulkImportBtn) {
    bulkFileInput.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const text = await file.text();
      const lines = text.split('\n').filter((l) => l.trim());
      if (lines.length < 2) {
        bulkResult!.innerHTML = `<p class="text-red-500 text-sm">CSV vazio ou sem cabeçalho.</p>`;
        bulkResult!.classList.remove('hidden');
        return;
      }
      const headers = lines[0].split(',').map((h) => h.trim());
      bulkParsedRows = lines.slice(1).map((line, i) => {
        const vals = line.split(',').map((v) => v.trim());
        const row: any = {};
        headers.forEach((h, idx) => { row[h] = vals[idx] || ''; });
        row['_row'] = i + 2;
        return row;
      });

      bulkPreviewBody!.innerHTML = bulkParsedRows.slice(0, 10).map((r, i) => `
        <tr><td class="p-2 border-b border-zinc-100">${r._row}</td><td class="p-2 border-b border-zinc-100 font-mono">${r.code || '-'}</td><td class="p-2 border-b border-zinc-100">${r.name || '-'}</td><td class="p-2 border-b border-zinc-100 text-right">${r.price || '-'}</td><td class="p-2 border-b border-zinc-100">${r.category_id || '-'}</td></tr>
      `).join('');
      bulkPreviewCount!.textContent = `${bulkParsedRows.length} linha(s) detectada(s). Mostrando até 10.`;
      bulkPreview!.classList.remove('hidden');
      bulkImportBtn!.disabled = false;
      bulkResult!.classList.add('hidden');
    });

    bulkImportBtn.addEventListener('click', async () => {
      if (bulkParsedRows.length === 0) return;
      const categoryOverride = bulkCategorySelect?.value || undefined;
      const products = bulkParsedRows.map((r) => ({
        id: r.id || `bulk-${Date.now()}-${r._row}`,
        code: r.code,
        name: r.name,
        price: parseFloat(r.price) || 0,
        cost: parseFloat(r.cost) || 0,
        category_id: categoryOverride || r.category_id || '',
        status: r.status || 'active',
        visible_to_client: r.visible_to_client !== 'false',
      }));
      try {
        const res = await fetch('/api/admin/products/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ products }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        bulkResult!.innerHTML = `<p class="text-emerald-600 text-sm font-bold">✅ ${data.count} produto(s) importado(s) com sucesso.</p>`;
        bulkResult!.classList.remove('hidden');
        bulkFileInput!.value = '';
        bulkParsedRows = [];
        bulkImportBtn!.disabled = true;
        bulkPreview!.classList.add('hidden');
      } catch (err: any) {
        bulkResult!.innerHTML = `<p class="text-red-500 text-sm">❌ ${err.message}</p>`;
        bulkResult!.classList.remove('hidden');
      }
    });
  }

  // ── Prestador: Sync WhatsApp ──
  const syncUrlInput = document.getElementById('sync-wb-url') as HTMLInputElement | null;
  const syncCategorySelect = document.getElementById('sync-category-select') as HTMLSelectElement | null;
  const syncBtn = document.getElementById('sync-wb-btn') as HTMLButtonElement | null;
  const syncResult = document.getElementById('sync-result') as HTMLDivElement | null;

  if (syncUrlInput && syncBtn && syncResult) {
    syncUrlInput.addEventListener('input', () => {
      syncBtn!.disabled = !syncUrlInput!.value.trim();
      syncResult!.classList.add('hidden');
    });

    syncBtn.addEventListener('click', async () => {
      const url = syncUrlInput!.value.trim();
      const category_id = syncCategorySelect?.value || undefined;
      try {
        syncBtn!.disabled = true;
        syncBtn!.textContent = '⏳ Sincronizando...';
        const res = await fetch('/api/admin/sync-whatsapp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, category_id }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        syncResult!.innerHTML = `<p class="text-emerald-600 text-sm font-bold">✅ ${data.message}</p>`;
        syncResult!.classList.remove('hidden');
      } catch (err: any) {
        syncResult!.innerHTML = `<p class="text-red-500 text-sm">❌ ${err.message}</p>`;
        syncResult!.classList.remove('hidden');
      } finally {
        syncBtn!.disabled = !syncUrlInput!.value.trim();
        syncBtn!.textContent = '🔄 Sincronizar';
      }
    });
  }

  // ── Prestador: Relatórios ──
  const reportPeriodSelect = document.getElementById('report-period') as HTMLSelectElement | null;
  const reportCategorySelect = document.getElementById('report-category') as HTMLSelectElement | null;
  const reportFetchBtn = document.getElementById('report-fetch-btn') as HTMLButtonElement | null;
  const reportLoading = document.getElementById('report-loading') as HTMLDivElement | null;
  const reportResult = document.getElementById('report-result') as HTMLDivElement | null;
  const reportEmpty = document.getElementById('report-empty') as HTMLDivElement | null;

  if (reportFetchBtn && reportResult && reportLoading && reportEmpty) {
    reportFetchBtn.addEventListener('click', async () => {
      const period = reportPeriodSelect?.value || '30';
      const category = reportCategorySelect?.value || '';
      const params = new URLSearchParams({ periodDays: period });
      if (category) params.set('category', category);
      try {
        reportLoading!.classList.remove('hidden');
        reportResult!.innerHTML = '';
        reportEmpty!.classList.add('hidden');
        const res = await fetch(`/api/engagement/stats?${params}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const stats = data.stats || [];
        if (stats.length === 0) {
          reportEmpty!.classList.remove('hidden');
          return;
        }
        reportResult!.innerHTML = `
          <table class="w-full text-sm border border-zinc-200 rounded">
            <thead class="bg-zinc-50">
              <tr><th class="p-3 border-b border-zinc-200 text-left text-zinc-500">Produto</th><th class="p-3 border-b border-zinc-200 text-right text-zinc-500">Eventos</th><th class="p-3 border-b border-zinc-200 text-right text-zinc-500">Último evento</th></tr>
            </thead>
            <tbody>
              ${stats.map((s: any) => `
                <tr><td class="p-2 border-b border-zinc-100">${s.product_name || s.product_id || '-'}</td><td class="p-2 border-b border-zinc-100 text-right font-bold">${s.count || 0}</td><td class="p-2 border-b border-zinc-100 text-right text-zinc-400 text-xs">${s.last_event || '-'}</td></tr>
              `).join('')}
            </tbody>
          </table>
        `;
      } catch (err: any) {
        reportResult!.innerHTML = `<p class="text-red-500 text-sm">❌ ${err.message}</p>`;
      } finally {
        reportLoading!.classList.add('hidden');
      }
    });
  }

  // ── Rastreamento de engajamento ──
  // Clique no card abre detalhes do produto (view = abertura do detalhe, 1x por sessão/produto)
  document.querySelectorAll<HTMLElement>('[data-open-product]').forEach((el) => {
    el.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      // Evita abrir detalhes ao clicar em botões/links de ação dentro do card
      if (target.closest('[data-add-to-cart], [data-track-wa], a, button')) return;
      const pid = el.dataset.openProduct || '';
      if (pid) openProductDetail(pid);
    });
  });

  // Impressão: produto visível na viewport (1x por sessão/produto)
  if ('IntersectionObserver' in window) {
    const impressionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pid = (entry.target as HTMLElement).dataset.trackImpression || '';
          if (pid && !impressedProducts.has(pid)) {
            impressedProducts.add(pid);
            trackEvent(pid, 'impression');
          }
          impressionObserver.unobserve(entry.target);
        }
      },
      { threshold: 0.35 }
    );
    document.querySelectorAll<HTMLElement>('[data-track-impression]').forEach((el) => {
      const pid = el.dataset.trackImpression || '';
      if (pid && !impressedProducts.has(pid)) impressionObserver.observe(el);
    });
  }

  // WhatsApp do produto
  document.querySelectorAll<HTMLElement>('[data-track-wa]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = el.dataset.trackWa || '';
      if (pid) trackEvent(pid, 'whatsapp_click');
    });
  });

  // Drawer de detalhes do produto
  document.querySelectorAll<HTMLElement>('[data-close-product-detail]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      closeProductDetail();
    });
  });
  const detailOverlay = document.getElementById('product-detail-overlay');
  if (detailOverlay) detailOverlay.addEventListener('click', closeProductDetail);

  // Toggle margins
  const toggleBtn = document.getElementById('toggle-margins-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      showCostMargins = !showCostMargins;
      renderApp();
    });
  }

  // Logout do modo lojista (limpa cookie no servidor)
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      fetch('/api/logout', { method: 'POST' }).finally(() => {
        window.location.href = '/entrar';
      });
    });
  }

  // Category filter
  document.querySelectorAll<HTMLButtonElement>('.cat-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      catalogDtCategory = btn.dataset.cat || 'all';
      renderApp();
    });
  });

  // Tag filter
  document.querySelectorAll<HTMLButtonElement>('.tag-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      catalogDtStatus = btn.dataset.tag || 'all';
      renderApp();
    });
  });

  // Search input
  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      catalogDtSearch = (e.target as HTMLInputElement).value;
      // Re-render without losing focus
      renderApp();
      const newSearch = document.getElementById('search-input') as HTMLInputElement | null;
      if (newSearch) {
        newSearch.focus();
        newSearch.setSelectionRange(newSearch.value.length, newSearch.value.length);
      }
    });
  }

  // Clear search
  const clearSearchBtn = document.getElementById('clear-search-btn');
  if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', () => {
      catalogDtSearch = '';
      renderApp();
    });
  }

  // Sort select
  const sortSelect = document.getElementById('sort-select') as HTMLSelectElement | null;
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      catalogDtSortCol = (e.target as HTMLSelectElement).value as any;
      renderApp();
    });
  }

  // Clear all filters
  const clearFiltersBtn = document.getElementById('clear-filters-btn');
  if (clearFiltersBtn) {
    clearFiltersBtn.addEventListener('click', () => {
      catalogDtCategory = 'all';
      catalogDtStatus = 'all';
      catalogDtSearch = '';
      renderApp();
    });
  }

  const resetAllBtn = document.getElementById('reset-all-filters-btn');
  if (resetAllBtn) {
    resetAllBtn.addEventListener('click', () => {
      catalogDtCategory = 'all';
      catalogDtStatus = 'all';
      catalogDtSearch = '';
      renderApp();
    });
  }

  // Copy buttons
  const copyMdBtn = document.getElementById('copy-markdown-btn');
  if (copyMdBtn) {
    copyMdBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(buildMarkdownText());
      showToast('Markdown copiado para a área de transferência!');
    });
  }

  const copyJsonBtn = document.getElementById('copy-json-btn');
  if (copyJsonBtn) {
    copyJsonBtn.addEventListener('click', () => {
      const apiData = catalog.categories.flatMap((cat) =>
        cat.products.filter(isEnabled).map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          price: p.price,
          category: cat.id,
          categoryName: cat.name,
          tags: p.tags,
          image: p.image || null,
          ...(perfil === 'lojista' && p.cost !== undefined ? { cost: p.cost } : {}),
        }))
      );
      navigator.clipboard.writeText(JSON.stringify(apiData, null, 2));
      showToast('JSON da API copiado para a área de transferência!');
    });
  }

  const copyCsvBtn = document.getElementById('copy-table-csv-btn');
  if (copyCsvBtn) {
    copyCsvBtn.addEventListener('click', () => {
      const header = 'Nome,Codigo,Categoria,Custo,PrecoVenda,Lucro,MargemPercentual\n';
      const rows = catalog.categories.flatMap((cat) =>
        cat.products.filter(isEnabled).map((p) => {
          const cost = p.cost ?? 0;
          const profit = (p.price - cost).toFixed(2);
          const margin = cost > 0 ? Math.round(((p.price - cost) / cost) * 100) : 0;
          return `"${p.name.replace(/"/g, '""')}","${p.code}","${cat.name}",${cost.toFixed(2)},${p.price.toFixed(2)},${profit},${margin}%`;
        })
      );
      navigator.clipboard.writeText(header + rows.join('\n'));
      showToast('Tabela CSV copiada para a área de transferência!');
    });
  }

  // ── Carrinho ──
  const openCartBtn = document.getElementById('open-cart-btn');
  if (openCartBtn) {
    openCartBtn.addEventListener('click', () => {
      cartOpen = true;
      renderApp();
    });
  }

  const closeCart = () => {
    cartOpen = false;
    renderApp();
  };
  document.querySelectorAll<HTMLElement>('[data-close-cart]').forEach((el) => {
    el.addEventListener('click', closeCart);
  });
  const cartOverlay = document.getElementById('cart-overlay');
  if (cartOverlay) cartOverlay.addEventListener('click', closeCart);

  // ── Info Modals (Entrega, Garantia, Pagamento) ──
  document.querySelectorAll<HTMLButtonElement>('[data-info-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.infoModal as 'entrega' | 'garantia' | 'pagamento' | undefined;
      if (id) openInfoModal(id);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-close-info-modal]').forEach((el) => {
    el.addEventListener('click', closeInfoModal);
  });

  const infoOverlay = document.querySelector('.info-modal-overlay');
  if (infoOverlay) infoOverlay.addEventListener('click', closeInfoModal);

  // Publish confirm modal
  document.querySelectorAll<HTMLElement>('[data-close-operation-success]').forEach((el) => {
    el.addEventListener('click', closeOperationSuccess);
  });

  // Product toggle confirm modal
  document.querySelectorAll<HTMLElement>('[data-close-product-toggle-confirm]').forEach((el) => {
    el.addEventListener('click', closeProductToggleConfirm);
  });

  // Clear cart confirm modal
  document.querySelectorAll<HTMLElement>('[data-close-clear-cart-confirm]').forEach((el) => {
    el.addEventListener('click', closeClearCartConfirm);
  });

  const clearCartConfirmBtn = document.querySelector<HTMLButtonElement>('[data-clear-cart-confirm]');
  if (clearCartConfirmBtn) {
    clearCartConfirmBtn.addEventListener('click', () => {
      clearCart();
      showToast('Carrinho esvaziado.');
      closeClearCartConfirm();
    });
  }

  const productToggleConfirmBtn = document.querySelector<HTMLButtonElement>('[data-product-toggle-confirm]');
  if (productToggleConfirmBtn) {
    productToggleConfirmBtn.addEventListener('click', () => {
      showToast('Ativação/desativação de produto é controlada pelo prestador. Use a edição do produto.');
      closeProductToggleConfirm();
    });
  }

  // ESC key to close info modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && infoModalOpen) {
      closeInfoModal();
    }
    if (e.key === 'Escape' && operationSuccess) {
      closeOperationSuccess();
    }
    if (e.key === 'Escape' && productToggleConfirm) {
      closeProductToggleConfirm();
    }
    if (e.key === 'Escape' && clearCartConfirmOpen) {
      closeClearCartConfirm();
    }
  });

  document.querySelectorAll<HTMLButtonElement>('[data-add-to-cart]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      addToCart(btn.dataset.addToCart || '');
    });
  });

  // Product Modal
  document.querySelectorAll<HTMLButtonElement>('[data-pm-new]').forEach((btn) => {
    btn.addEventListener('click', () => openProductModal(null));
  });

  // Export CSV via endpoint
  document.querySelectorAll<HTMLButtonElement>('[data-export-csv]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/admin/products/export');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `catalogo-export-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('CSV exportado com sucesso!');
      } catch (err) {
        showToast('Falha ao exportar CSV');
      }
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-pm-edit]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openProductModal(btn.dataset.pmEdit || null);
    });
  });

  // ── Import CSV ──
  const importCsvBtn = document.querySelector<HTMLButtonElement>('[data-import-csv]');
  const csvFileInput = document.getElementById('csv-file-input') as HTMLInputElement | null;
  if (importCsvBtn && csvFileInput) {
    importCsvBtn.addEventListener('click', () => csvFileInput.click());
    csvFileInput.addEventListener('change', async () => {
      const file = csvFileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const rows = parseCsv(text);
        if (rows.length < 2) { showToast('CSV vazio ou sem dados'); return; }
        const headers = rows[0].map((h) => h.trim());
        const products = rows.slice(1)
          .filter((r) => r.some((c) => c.trim() !== ''))
          .map((r) => {
            const obj: Record<string, string> = {};
            headers.forEach((h, i) => { obj[h] = (r[i] ?? '').trim(); });
            return mapCsvRow(obj);
          });
        if (products.length === 0) { showToast('Nenhum produto válido no CSV'); return; }
        showToast(`Importando ${products.length} produtos...`);
        const res = await fetch('/api/admin/products/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ products }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        showToast(`Importados ${data?.count ?? products.length} produtos com sucesso.`);
        renderApp();
      } catch (err) {
        showToast('Erro ao importar CSV');
      } finally {
        csvFileInput.value = '';
      }
    });
  }
  document.querySelectorAll<HTMLElement>('[data-pm-close], [data-pm-cancel]').forEach((el) => {
    el.addEventListener('click', closeProductModal);
  });
  // Atualiza o rótulo do toggle "Ativo na vitrine" sem re-render
  const pmActiveEl = document.getElementById('pm-active') as HTMLInputElement | null;
  if (pmActiveEl) {
    pmActiveEl.addEventListener('change', () => {
      const label = document.getElementById('pm-active-label');
      if (label) label.textContent = pmActiveEl.checked ? 'Ativo' : 'Inativo';
    });
  }
  // Salva os valores do formulário atual antes de trocar de aba
  const saveProductModalFields = () => {
    const g = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value;
    const getNum = (id: string) => parseFloat(g(id) || '0') || 0;
    if (document.getElementById('pm-name')) productModalData.name = g('pm-name') || productModalData.name || '';
    if (document.getElementById('pm-code')) productModalData.code = g('pm-code') || productModalData.code || '';
    if (document.getElementById('pm-category')) productModalData.category_id = g('pm-category') || productModalData.category_id || '';
    if (document.getElementById('pm-cost')) productModalData.cost = getNum('pm-cost');
    if (document.getElementById('pm-price')) productModalData.price = getNum('pm-price');
    if (document.getElementById('pm-price-max')) {
      const v = parseFloat(g('pm-price-max') || '0');
      productModalData.price_max = v > 0 ? v : null;
    }
    if (document.getElementById('pm-qty')) productModalData.qty_on_hand = parseInt(g('pm-qty') || '0', 10) || 0;
    const trackEl = document.getElementById('pm-track') as HTMLInputElement | null;
    if (trackEl) productModalData.track_stock = trackEl.checked;
    if (document.getElementById('pm-image')) productModalData.image_url = g('pm-image') || productModalData.image_url || '';
    if (document.getElementById('pm-highlights')) {
      productModalData.highlights = (g('pm-highlights') || '').split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (document.getElementById('pm-tags')) {
      productModalData.tags = (g('pm-tags') || '').split(',').map((s) => s.trim()).filter(Boolean);
    }
    const activeEl = document.getElementById('pm-active') as HTMLInputElement | null;
    if (activeEl) productModalData.requested_active = activeEl.checked;
  };

  document.querySelectorAll<HTMLButtonElement>('[data-pm-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveProductModalFields();
      productModalTab = btn.dataset.pmTab as any;
      renderApp();
    });
  });

  // Salva campos também ao clicar em Criar/Salvar
  const pmSave = document.querySelector<HTMLButtonElement>('[data-pm-save]');
  if (pmSave) {
    pmSave.addEventListener('click', async () => {
      // Salva campos do formulário atual antes de coletar dados
      saveProductModalFields();

      const get = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value || '';
      const d = productModalData || {};
      const isNew = !productModalEditingId;
      const data: any = {
        name: get('pm-name') || d.name || '',
        code: get('pm-code') || d.code || '',
        category_id: get('pm-category') || d.category_id || '',
        cost: (get('pm-cost') ? parseFloat(get('pm-cost')) : (d.cost ?? 0)) || 0,
        price: (get('pm-price') ? parseFloat(get('pm-price')) : (d.price ?? 0)) || 0,
        price_max: (() => {
          const v = get('pm-price-max') ? parseFloat(get('pm-price-max')) : (d.price_max ?? 0);
          return v > 0 ? v : null;
        })(),
        qty_on_hand: get('pm-qty') ? (parseInt(get('pm-qty'), 10) || 0) : (d.qty_on_hand ?? 0),
        track_stock: document.getElementById('pm-track') ? ((document.getElementById('pm-track') as HTMLInputElement | null)?.checked || false) : (d.track_stock ?? true),
        image_url: get('pm-image') || d.image_url || null,
        highlights: (get('pm-highlights') ? get('pm-highlights').split(',').map((s) => s.trim()).filter(Boolean) : (d.highlights || [])),
        tags: (get('pm-tags') ? get('pm-tags').split(',').map((s) => s.trim()).filter(Boolean) : (d.tags || [])),
      };
      if (isNew) {
        // Gera ID único para o novo produto
        data.id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `prod-${Date.now()}`;
      }

      // Ação a solicitar ao prestador (status/visibilidade só mudam após aprovação)
      const wantsActive = d.requested_active !== false;
      const wasActive = d.currently_active !== false;
      const requestedAction: 'publish' | 'activate' | 'deactivate' | 'update' = isNew
        ? 'publish'
        : wantsActive === wasActive
          ? 'update'
          : wantsActive
            ? 'activate'
            : 'deactivate';

      // Validação de campos obrigatórios
      if (!data.name || !data.name.trim()) {
        showToast('Preencha o nome do produto.');
        return;
      }
      if (!data.code || !data.code.trim()) {
        showToast('Preencha o código do produto.');
        return;
      }
      if (!data.category_id) {
        // Fallback para a primeira categoria
        data.category_id = catalog.categories[0]?.id || '';
        if (!data.category_id) {
          showToast('Selecione uma categoria.');
          return;
        }
      }

      try {
        const url = productModalEditingId ? `/api/admin/products/${productModalEditingId}` : '/api/admin/products';
        const method = productModalEditingId ? 'PUT' : 'POST';
        const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        const resData = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(resData.error || resData.message || `HTTP ${res.status}`);

        // Atualiza o catálogo em memória para refletir a criação/edição imediatamente
        if (isNew) {
          const cat = catalog.categories.find((c) => c.id === data.category_id);
          if (cat) {
            const newProduct: Product = {
              id: data.id,
              code: data.code,
              name: data.name,
              cost: data.cost,
              price: data.price,
              price_max: data.price_max,
              highlights: data.highlights || [],
              tags: data.tags || [],
              enabled: resData.status === 'active' && resData.visible_to_client !== false,
              image: data.image_url || undefined,
            };
            cat.products.unshift(newProduct);
          }
        } else {
          // Edição: atualiza o produto existente no catálogo em memória
          for (const cat of catalog.categories) {
            const idx = cat.products.findIndex((p) => p.id === productModalEditingId);
            if (idx >= 0) {
              cat.products[idx] = {
                ...cat.products[idx],
                name: data.name,
                code: data.code,
                cost: data.cost,
                price: data.price,
                price_max: data.price_max,
                highlights: data.highlights || [],
                tags: data.tags || [],
                image: data.image_url || cat.products[idx].image,
              };
              // Se a categoria mudou, move o produto
              if (data.category_id && data.category_id !== cat.id) {
                const newCat = catalog.categories.find((c) => c.id === data.category_id);
                if (newCat) {
                  const [moved] = cat.products.splice(idx, 1);
                  newCat.products.unshift(moved);
                }
              }
              break;
            }
          }
        }

        const targetId = productModalEditingId || data.id;

        // Registra a intenção junto ao prestador (publicar/ativar/desativar/atualizar)
        let requestOk = true;
        try {
          const reqRes = await fetch('/api/prestador/solicitar-publicacao', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ productId: targetId, action: requestedAction }),
          });
          const reqData = await reqRes.json().catch(() => ({}));
          if (!reqRes.ok || reqData.success === false) {
            throw new Error(reqData.error || reqData.message || `HTTP ${reqRes.status}`);
          }
        } catch (reqErr: any) {
          requestOk = false;
          console.error('[ProductModal] Falha ao solicitar aprovação:', reqErr?.message || reqErr);
        }

        closeProductModal();

        const actionCopy: Record<string, { subtitle: string; message: string }> = {
          publish: {
            subtitle: 'Publicação solicitada',
            message: 'O produto foi cadastrado e enviado ao prestador. Ele aparecerá na vitrine após a aprovação.',
          },
          activate: {
            subtitle: 'Ativação solicitada',
            message: 'As alterações foram salvas. A ativação do produto foi enviada ao prestador para aprovação.',
          },
          deactivate: {
            subtitle: 'Desativação solicitada',
            message: 'As alterações foram salvas. A desativação do produto foi enviada ao prestador para aprovação.',
          },
          update: {
            subtitle: 'Atualização enviada',
            message: 'As alterações foram salvas e enviadas ao prestador para atualização do catálogo.',
          },
        };
        const copy = actionCopy[requestedAction];

        if (requestOk) {
          openOperationSuccess({
            tone: 'success',
            title: isNew ? 'Produto criado!' : 'Produto atualizado!',
            subtitle: copy.subtitle,
            message: copy.message,
          });
        } else {
          openOperationSuccess({
            tone: 'warning',
            title: isNew ? 'Produto criado' : 'Produto atualizado',
            subtitle: 'Solicitação não enviada',
            message: 'As alterações foram salvas, mas não foi possível avisar o prestador. Tente novamente pela edição do produto.',
          });
        }
      } catch (err: any) {
        console.error('[ProductModal] Erro ao salvar:', err?.message || err);
        showToast(`Erro ao salvar produto: ${err?.message || 'erro desconhecido'}`);
      }
    });
  }
  document.querySelectorAll<HTMLButtonElement>('[data-cart-inc]').forEach((btn) => {
    btn.addEventListener('click', () => changeCartQty(btn.dataset.cartInc || '', 1));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-cart-dec]').forEach((btn) => {
    btn.addEventListener('click', () => changeCartQty(btn.dataset.cartDec || '', -1));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-cart-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeCartItem(btn.dataset.cartRemove || ''));
  });

  // Formulário do cliente — persiste sem re-render (mantém foco)
  bindClientField('client-nome', (v) => {
    clientInfo.nome = v;
  });
  bindClientField('client-telefone', (v) => {
    clientInfo.telefone = v;
  });
  bindClientField('client-bairro', (v) => {
    clientInfo.bairro = v;
  });
  bindClientField('client-entrega', (v) => {
    clientInfo.entrega = v === 'retirada' ? 'retirada' : 'motoboy';
  });
  bindClientField('client-obs', (v) => {
    clientInfo.obs = v;
  });

  bindClientField('client-delivery-fee', (v) => {
    clientInfo.deliveryFee = Number.parseFloat(v.replace(/[^0-9,.-]/g, '').replace(',', '.')) || 0;
    saveJson(CLIENT_KEY, clientInfo);
  });

  const sendWaBtn = document.getElementById('cart-send-wa');
  if (sendWaBtn) {
    sendWaBtn.addEventListener('click', async () => {
      if (cart.length === 0) {
        showToast('Carrinho vazio!');
        return;
      }
      const store = catalog.store || {};
      const waNumber = (store.whatsapp || '').replace(/\D/g, '');
      const report = document.getElementById('order-report');
      if (report) report.innerHTML = buildOrderReportInner();
      const html = report ? report.innerHTML : '';
      if (!html.trim()) {
        showToast('Não foi possível gerar o recibo.');
        return;
      }
      // Rastreamento: pedido via WhatsApp (um evento por produto no carrinho)
      for (const item of cart) {
        trackEvent(item.id, 'order_wa');
      }
      try {
        // Gera o HTML do recibo
        const fullHtml = `
          <!DOCTYPE html>
          <html lang="pt-BR">
          <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Pedido ${formatOrderNo()} - ${store.name || 'Loja'}</title>
            <style>
              @page { size: A4; margin: 12mm; }
              * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
              body { font-family: 'Archivo', 'Trebuchet MS', ui-sans-serif, system-ui, sans-serif; font-size: 14px; color: #1f2937; margin: 0; padding: 0; background: #fff; }
              .max-w-190mm { max-width: 190mm; margin: 0 auto; }
              .border-b-6 { border-bottom: 6px solid #f16351; }
              .border-t-2 { border-top: 2px solid #f16351; }
              .border-t { border-top: 1px solid #d1d5db; }
              .border { border: 1px solid #d1d5db; }
              .border-zinc-200 { border-color: #e5e7eb; }
              .border-zinc-300 { border-color: #d1d5db; }
              .border-b { border-bottom: 1px solid #e5e7eb; }
              .border-[#f16351] { border-color: #f16351; }
              .border-[#f16351]/40 { border-color: rgba(241, 99, 81, 0.4); }
              .border-[#f16351]/30 { border-color: rgba(241, 99, 81, 0.3); }
              .border-[#60d3ef]/30 { border-color: rgba(96, 211, 239, 0.3); }
              .bg-[#f16351] { background-color: #f16351; }
              .bg-[#f16351]/10 { background-color: rgba(241, 99, 81, 0.1); }
              .bg-[#f16351]/20 { background-color: rgba(241, 99, 81, 0.2); }
              .bg-[#60d3ef]/10 { background-color: rgba(96, 211, 239, 0.1); }
              .bg-[#60d3ef]/20 { background-color: rgba(96, 211, 239, 0.2); }
              .text-[#f16351] { color: #f16351; }
              .text-[#f16351]/90 { color: rgba(241, 99, 81, 0.9); }
              .text-[#f16351]/80 { color: rgba(241, 99, 81, 0.8); }
              .text-[#f16351]/60 { color: rgba(241, 99, 81, 0.6); }
              .text-[#60d3ef] { color: #60d3ef; }
              .text-[#60d3ef]/90 { color: rgba(96, 211, 239, 0.9); }
              .text-[#60d3ef]/60 { color: rgba(96, 211, 239, 0.6); }
              .text-[#04052d] { color: #04052d; }
              .text-zinc-500 { color: #6b7280; }
              .text-zinc-600 { color: #4b5563; }
              .text-zinc-700 { color: #374151; }
              .text-zinc-900 { color: #111827; }
              .text-4xl { font-size: 2.25rem; }
              .text-3xl { font-size: 1.875rem; }
              .text-2xl { font-size: 1.5rem; }
              .text-xl { font-size: 1.25rem; }
              .text-lg { font-size: 1.125rem; }
              .text-base { font-size: 1rem; }
              .text-sm { font-size: 0.875rem; }
              .text-xs { font-size: 0.75rem; }
              .text-[#0a8754] { color: #0a8754; }
              .text-[#0a8754]/60 { color: rgba(10, 135, 84, 0.6); }
              .text-[#0a8754]/80 { color: rgba(10, 135, 84, 0.8); }
              .text-[#0a8754].text-white { color: #fff; }
              .bg-[#0a8754].text-white { background: #0a8754; color: #fff; }
              .font-black { font-weight: 900; }
              .font-semibold { font-weight: 600; }
              .font-bold { font-weight: 700; }
              .leading-none { line-height: 1; }
              .leading-relaxed { line-height: 1.625; }
              .uppercase { text-transform: uppercase; }
              .tracking-wider { letter-spacing: 0.05em; }
              .text-right { text-align: right; }
              .text-center { text-align: center; }
              .text-left { text-align: left; }
              .flex { display: flex; }
              .flex-1 { flex: 1 1 0%; }
              .items-start { align-items: flex-start; }
              .items-center { align-items: center; }
              .items-end { align-items: flex-end; }
              .justify-between { justify-content: space-between; }
              .gap-6 { gap: 1.5rem; }
              .gap-5 { gap: 1.25rem; }
              .gap-4 { gap: 1rem; }
              .gap-3 { gap: 0.75rem; }
              .gap-1_5 { gap: 0.375rem; }
              .w-6 { width: 1.5rem; }
              .w-8 { width: 2rem; }
              .w-10 { width: 2.5rem; }
              .w-12 { width: 3rem; }
              .w-72 { width: 18rem; }
              .w-full { width: 100%; }
              .h-6 { height: 1.5rem; }
              .h-8 { height: 2rem; }
              .h-10 { height: 2.5rem; }
              .h-12 { height: 3rem; }
              .rounded-sm { border-radius: 0.125rem; }
              .rounded { border-radius: 0.25rem; }
              .rounded-lg { border-radius: 0.5rem; }
              .rounded-xl { border-radius: 0.75rem; }
              .rounded-2xl { border-radius: 1rem; }
              .rounded-full { border-radius: 9999px; }
              .object-cover { object-fit: cover; }
              .shadow-sm { box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05); }
              .shadow-xs { box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05); }
              .col-span-2 { grid-column: span 2; }
              .table { width: 100%; border-collapse: collapse; }
              .break-all { word-break: break-all; }
              img { max-width: 100%; height: auto; }
              .mt-1 { margin-top: 0.25rem; }
              .mt-3 { margin-top: 0.75rem; }
              .mt-4 { margin-top: 1rem; }
              .mt-5 { margin-top: 1.25rem; }
              .mt-6 { margin-top: 1.5rem; }
              .mb-1 { margin-bottom: 0.25rem; }
              .mb-2 { margin-bottom: 0.5rem; }
              .mb-4 { margin-bottom: 1rem; }
              .mb-5 { margin-bottom: 1.25rem; }
              .p-2_5 { padding: 0.625rem; }
              .p-3 { padding: 0.75rem; }
              .p-4 { padding: 1rem; }
              .pt-2 { padding-top: 0.5rem; }
              .pt-3 { padding-top: 0.75rem; }
              .pb-3 { padding-bottom: 0.75rem; }
              .opacity-50 { opacity: 0.5; }
              .space-y-1 > * + * { margin-top: 0.25rem; }
              .space-y-2 > * + * { margin-top: 0.5rem; }
              .gap-x-4 { column-gap: 1rem; }
              .gap-y-2 { row-gap: 0.5rem; }
              .leading-none { line-height: 1; }
              @media print {
                body { background: #fff !important; }
                .no-print { display: none !important; }
              }
            </style>
          </head>
          <body>
            <div class="max-w-190mm">
              ${html}
            </div>
            <script>
              window.onload = function() { window.print(); setTimeout(function(){ window.close(); }, 1000); };
            </script>
          </body>
          </html>
        `;

        // Envia o PDF para o servidor (Supabase Storage) para obter URL pública
        const msg = buildOrderMessage();
        if (msg === null) return;
        let pdfUrl = '';
        try {
          const resp = await fetch('/api/temp-pdf?orderNo=' + encodeURIComponent(formatOrderNo()), {
            method: 'POST',
            headers: { 'Content-Type': 'application/pdf' },
            body: fullHtml,
          });
          const result = await resp.json();
          if (result.ok && result.url) {
            pdfUrl = result.url;
            showToast('Recibo enviado para o servidor!');
          } else {
            console.error('[Temp PDF] servidor retornou erro:', result.error);
            showToast('Falha ao hospedar recibo. Enviando sem link.');
          }
        } catch (err) {
          console.error('[Temp PDF] erro ao enviar:', err.message);
          showToast('Falha ao hospedar recibo. Enviando sem link.');
        }
        const msgWithPdf = pdfUrl
          ? `${msg}\n\n📄 Recibo do pedido (PDF): ${pdfUrl}\nAbra o link para visualizar e baixar o recibo completo.`
          : msg;
        window.open(
          `https://wa.me/${waNumber}?text=${encodeURIComponent(msgWithPdf)}`,
          '_blank',
          'noopener'
        );
        showToast('Pedido aberto no WhatsApp!');
      } catch (err) {
        console.error('[WhatsApp PDF] erro:', err.message);
        const msg = buildOrderMessage();
        if (msg === null) return;
        window.open(
          `https://wa.me/${waNumber}?text=${encodeURIComponent(msg)}`,
          '_blank',
          'noopener'
        );
        showToast('Pedido aberto no WhatsApp (sem anexo PDF).');
      }
    });
  }
  const printBtn = document.getElementById('cart-print-pdf');
  if (printBtn) {
    printBtn.addEventListener('click', () => {
      if (cart.length === 0) {
        showToast('Carrinho vazio!');
        return;
      }
      // Atualiza o relatório com os dados atuais do formulário antes de imprimir
      const report = document.getElementById('order-report');
      if (report) report.innerHTML = buildOrderReportInner();
      const html = report ? report.innerHTML : '';
      if (!html.trim()) {
        showToast('Não foi possível gerar o relatório.');
        return;
      }
      const store = catalog.store || {};
      const win = window.open('', '_blank', 'width=800,height=900');
      if (!win) {
        showToast('Popup bloqueado pelo navegador. Permita pop-ups neste site.');
        return;
      }
      win.document.write(`
        <!DOCTYPE html>
        <html lang="pt-BR">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Pedido ${formatOrderNo()} - ${store.name || 'Loja'}</title>
          <style>
            @page { size: A4; margin: 12mm; }
            * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
            body { font-family: 'Archivo', 'Trebuchet MS', ui-sans-serif, system-ui, sans-serif; font-size: 14px; color: #1f2937; margin: 0; padding: 0; background: #fff; }
            .max-w-190mm { max-width: 190mm; margin: 0 auto; }
            .border-b-6 { border-bottom: 6px solid #f16351; }
            .border-t-2 { border-top: 2px solid #f16351; }
            .border-t { border-top: 1px solid #d1d5db; }
            .border { border: 1px solid #d1d5db; }
            .border-zinc-200 { border-color: #e5e7eb; }
            .border-zinc-300 { border-color: #d1d5db; }
            .border-b { border-bottom: 1px solid #e5e7eb; }
            .border-\[\#f16351\] { border-color: #f16351; }
            .border-\[\#f16351\]\/40 { border-color: rgba(241, 99, 81, 0.4); }
            .border-\[\#f16351\]\/30 { border-color: rgba(241, 99, 81, 0.3); }
            .border-\[\#60d3ef\]\/30 { border-color: rgba(96, 211, 239, 0.3); }
            .bg-\[\#f16351\] { background-color: #f16351; }
            .bg-\[\#f16351\]\/10 { background-color: rgba(241, 99, 81, 0.1); }
            .bg-\[\#f16351\]\/20 { background-color: rgba(241, 99, 81, 0.2); }
            .bg-\[\#60d3ef\]\/10 { background-color: rgba(96, 211, 239, 0.1); }
            .bg-\[\#60d3ef\]\/20 { background-color: rgba(96, 211, 239, 0.2); }
            .text-\[\#f16351\] { color: #f16351; }
            .text-\[\#f16351\]\/90 { color: rgba(241, 99, 81, 0.9); }
            .text-\[\#f16351\]\/80 { color: rgba(241, 99, 81, 0.8); }
            .text-\[\#f16351\]\/60 { color: rgba(241, 99, 81, 0.6); }
            .text-\[\#60d3ef\] { color: #60d3ef; }
            .text-\[\#60d3ef\]\/90 { color: rgba(96, 211, 239, 0.9); }
            .text-\[\#60d3ef\]\/60 { color: rgba(96, 211, 239, 0.6); }
            .text-\[\#04052d\] { color: #04052d; }
            .text-zinc-500 { color: #6b7280; }
            .text-zinc-600 { color: #4b5563; }
            .text-zinc-700 { color: #374151; }
            .text-zinc-900 { color: #111827; }
            .text-4xl { font-size: 2.25rem; }
            .text-3xl { font-size: 1.875rem; }
            .text-2xl { font-size: 1.5rem; }
            .text-xl { font-size: 1.25rem; }
            .text-lg { font-size: 1.125rem; }
            .text-base { font-size: 1rem; }
            .text-sm { font-size: 0.875rem; }
            .text-xs { font-size: 0.75rem; }
            .text-\[\#0a8754\] { color: #0a8754; }
            .text-\[\#0a8754\]\/60 { color: rgba(10, 135, 84, 0.6); }
            .text-\[\#0a8754\]\/80 { color: rgba(10, 135, 84, 0.8); }
            .text-\[\#0a8754\].text-white { color: #fff; }
            .bg-\[\#0a8754\].text-white { background: #0a8754; color: #fff; }
            .font-black { font-weight: 900; }
            .font-semibold { font-weight: 600; }
            .font-bold { font-weight: 700; }
            .leading-none { line-height: 1; }
            .leading-relaxed { line-height: 1.625; }
            .uppercase { text-transform: uppercase; }
            .tracking-wider { letter-spacing: 0.05em; }
            .text-right { text-align: right; }
            .text-center { text-align: center; }
            .text-left { text-align: left; }
            .flex { display: flex; }
            .flex-1 { flex: 1 1 0%; }
            .items-start { align-items: flex-start; }
            .items-center { align-items: center; }
            .items-end { align-items: flex-end; }
            .justify-between { justify-content: space-between; }
            .gap-6 { gap: 1.5rem; }
            .gap-5 { gap: 1.25rem; }
            .gap-4 { gap: 1rem; }
            .gap-3 { gap: 0.75rem; }
            .gap-1_5 { gap: 0.375rem; }
            .w-6 { width: 1.5rem; }
            .w-8 { width: 2rem; }
            .w-10 { width: 2.5rem; }
            .w-12 { width: 3rem; }
            .w-72 { width: 18rem; }
            .w-full { width: 100%; }
            .h-6 { height: 1.5rem; }
            .h-8 { height: 2rem; }
            .h-10 { height: 2.5rem; }
            .h-12 { height: 3rem; }
            .rounded-sm { border-radius: 0.125rem; }
            .rounded { border-radius: 0.25rem; }
            .rounded-lg { border-radius: 0.5rem; }
            .rounded-xl { border-radius: 0.75rem; }
            .rounded-2xl { border-radius: 1rem; }
            .rounded-full { border-radius: 9999px; }
            .object-cover { object-fit: cover; }
            .shadow-sm { box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05); }
            .shadow-xs { box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05); }
            .col-span-2 { grid-column: span 2; }
            .table { width: 100%; border-collapse: collapse; }
            .break-all { word-break: break-all; }
            img { max-width: 100%; height: auto; }
            .mt-1 { margin-top: 0.25rem; }
            .mt-3 { margin-top: 0.75rem; }
            .mt-4 { margin-top: 1rem; }
            .mt-5 { margin-top: 1.25rem; }
            .mt-6 { margin-top: 1.5rem; }
            .mb-1 { margin-bottom: 0.25rem; }
            .mb-2 { margin-bottom: 0.5rem; }
            .mb-4 { margin-bottom: 1rem; }
            .mb-5 { margin-bottom: 1.25rem; }
            .p-2_5 { padding: 0.625rem; }
            .p-3 { padding: 0.75rem; }
            .p-4 { padding: 1rem; }
            .pt-2 { padding-top: 0.5rem; }
            .pt-3 { padding-top: 0.75rem; }
            .pb-3 { padding-bottom: 0.75rem; }
            .opacity-50 { opacity: 0.5; }
            .space-y-1 > * + * { margin-top: 0.25rem; }
            .space-y-2 > * + * { margin-top: 0.5rem; }
            .gap-x-4 { column-gap: 1rem; }
            .gap-y-2 { row-gap: 0.5rem; }
            .leading-none { line-height: 1; }
            @media print {
              body { background: #fff !important; }
              .no-print { display: none !important; }
            }
          </style>
        </head>
        <body>
          <div class="max-w-190mm">
            ${html}
          </div>
          <script>
            window.onload = function() { window.print(); setTimeout(function(){ window.close(); }, 1000); };
          </script>
        </body>
        </html>
      `);
      win.document.close();
      showToast('Relatório aberto para impressão (PDF).');
    });
  }

  const copyOrderBtn = document.getElementById('cart-copy');
  if (copyOrderBtn) {
    copyOrderBtn.addEventListener('click', () => {
      const msg = buildOrderMessage();
      if (msg === null) return;
      navigator.clipboard.writeText(msg);
      showToast('Resumo do pedido copiado!');
    });
  }

  const clearCartBtn = document.getElementById('cart-clear');
  if (clearCartBtn) {
    clearCartBtn.addEventListener('click', () => {
      openClearCartConfirm();
    });
  }

  // ── Engajamento: buscar e renderizar dados da aba Engajamento ──
  if (activeTab === 'engagement' && perfil === 'lojista') {
    const periodSelect = document.getElementById('eng-period') as HTMLSelectElement | null;
    const topNSelect = document.getElementById('eng-top-n') as HTMLSelectElement | null;
    const searchInput = document.getElementById('eng-search') as HTMLInputElement | null;
    const refreshBtn = document.getElementById('eng-refresh') as HTMLButtonElement | null;

    // Retenção dos últimos dados filtrados para exportação
    let lastEngagementStats: any[] = [];
    let lastEngagementFiltered: any[] = [];
    let lastEngagementParams: { period: string; category: string; chartMetric: string; topN: number } = {
      period: '30',
      category: '',
      chartMetric: 'views',
      topN: 10,
    };

    async function loadEngagementStats() {
      const period = periodSelect?.value || '30';
      const topN = parseInt(topNSelect?.value || '10', 10);
      const search = searchInput?.value?.toLowerCase().trim() || '';
      const chartPeriodEl = document.getElementById('eng-chart-period');
      const btn = document.getElementById('eng-refresh') as HTMLButtonElement | null;
      const originalBtnHtml = btn?.innerHTML || '🔄 Atualizar';

      if (btn) {
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.innerHTML = '<span class="inline-block animate-spin" aria-hidden="true">↻</span><span>Atualizando…</span>';
        btn.classList.add('opacity-70', 'cursor-not-allowed');
      }

      if (chartPeriodEl) {
        chartPeriodEl.textContent = `Período: últimos ${period} dias`;
      }

      try {
        const res = await fetch(
          `/api/engagement/stats?period=${period}`
        );

        // Verifica se a resposta é JSON (evita quebrar se o servidor retornar HTML/404)
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          const text = await res.text();
          console.error('[Engajamento] Resposta não-JSON do servidor:', res.status, text.substring(0, 200));
          throw new Error(`Endpoint não disponível (HTTP ${res.status}). Verifique se o servidor foi redeployado.`);
        }

        const { stats, periodDays } = await res.json();
        lastEngagementStats = stats || [];
        lastEngagementParams = { period, category: '', chartMetric: 'views', topN };
        renderEngagementData(lastEngagementStats, parseInt(period, 10), 'views', topN, search);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[Engajamento] Erro:', msg);
        const tableBody = document.getElementById('eng-table-body');
        const metrics = ['eng-metric-impressions', 'eng-metric-views', 'eng-metric-wa', 'eng-metric-cart', 'eng-metric-orders'];
        if (tableBody) {
          tableBody.innerHTML =
            `<tr><td colspan="9" class="p-4 text-center"><div class="flex flex-col items-center gap-2"><span class="text-red-600 font-medium">${escapeHtml(msg)}</span><button id="eng-retry" class="text-xs bg-zinc-100 hover:bg-zinc-200 text-zinc-900 px-3 py-1 rounded border border-zinc-300 transition">Tentar novamente</button></div></td></tr>`;
          const retryBtn = document.getElementById('eng-retry');
          if (retryBtn) retryBtn.addEventListener('click', loadEngagementStats);
        }
        metrics.forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.textContent = '—';
        });
        const chartContainer = document.getElementById('eng-chart-container');
        if (chartContainer) {
          chartContainer.innerHTML = '<div class="text-center text-red-500 text-sm">Erro ao carregar gráfico</div>';
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
          btn.innerHTML = originalBtnHtml;
          btn.classList.remove('opacity-70', 'cursor-not-allowed');
        }
      }
    }

    function renderEngagementData(
      stats: any[],
      periodDays: number,
      chartMetric: string = 'views',
      topN: number = 10,
      search: string = ''
    ) {
      // Busca por produto (case-insensitive)
      const filtered = search
        ? stats.filter((s) => String(s.product_name || s.product_id || '').toLowerCase().includes(search))
        : stats;

      // Ordena pela métrica padrão (desc) — cada gráfico reordena por sua própria métrica
      filtered.sort((a, b) => (b.views || 0) - (a.views || 0));

      // Retenção para exportação
      lastEngagementFiltered = filtered;

      // Métricas resumo (sobre todos os stats do período/filtro de categoria)
      const totals = stats.reduce(
        (acc, s) => ({
          impressions: acc.impressions + (s.impressions || 0),
          views: acc.views + (s.views || 0),
          wa: acc.wa + (s.whatsapp_clicks || 0),
          cart: acc.cart + (s.cart_adds || 0),
          orders: acc.orders + (s.orders || 0),
        }),
        { impressions: 0, views: 0, wa: 0, cart: 0, orders: 0 }
      );

      const elImpressions = document.getElementById('eng-metric-impressions');
      const elViews = document.getElementById('eng-metric-views');
      const elWa = document.getElementById('eng-metric-wa');
      const elCart = document.getElementById('eng-metric-cart');
      const elOrders = document.getElementById('eng-metric-orders');
      if (elImpressions) elImpressions.textContent = totals.impressions.toLocaleString();
      if (elViews) elViews.textContent = totals.views.toLocaleString();
      if (elWa) elWa.textContent = totals.wa.toLocaleString();
      if (elCart) elCart.textContent = totals.cart.toLocaleString();
      if (elOrders) elOrders.textContent = totals.orders.toLocaleString();

      // Tabela de ranking
      const tableBody = document.getElementById('eng-table-body');
      if (tableBody) {
        if (filtered.length === 0) {
          const emptyMsg = search ? 'Nenhum produto encontrado com esse termo.' : 'Sem dados no período';
          const emptySub = search ? 'Tente outro termo de busca ou limpe o filtro.' : 'Ajuste o período ou a categoria e tente novamente.';
          tableBody.innerHTML = `<tr><td colspan="9" class="p-4 text-center"><div class="flex flex-col items-center gap-2"><p class="text-2xl">📭</p><p class="text-sm font-medium text-zinc-800">${emptyMsg}</p><p class="text-xs text-zinc-500 mt-1">${emptySub}</p></div></td></tr>`;
        } else {
          tableBody.innerHTML = filtered
          .map(
            (s) => `
            <tr class="hover:bg-zinc-50 border-b border-zinc-100 text-xs">
              <td class="p-3 font-medium text-zinc-900 min-w-[140px]"><div class="truncate">${escapeHtml(
                s.product_name || s.product_id
              )}</div></td>
              <td class="p-3 text-zinc-600">${escapeHtml(s.category || '-')}</td>
              <td class="p-3 text-right font-mono text-zinc-700">${(s.impressions || 0).toLocaleString()}</td>
              <td class="p-3 text-right font-mono text-zinc-700">${(s.views || 0).toLocaleString()}</td>
              <td class="p-3 text-right font-mono text-zinc-700">${(s.whatsapp_clicks || 0).toLocaleString()}</td>
              <td class="p-3 text-right font-mono text-zinc-700">${(s.cart_adds || 0).toLocaleString()}</td>
              <td class="p-3 text-right font-mono text-zinc-700">${(s.orders || 0).toLocaleString()}</td>
              <td class="p-3 text-right font-mono text-zinc-700">${(s.ctr || 0)}%</td>
              <td class="p-3 text-right font-mono text-zinc-500">${s.last_interaction ? new Date(s.last_interaction).toLocaleDateString('pt-BR') : '—'}</td>
            </tr>
          `
          )
          .join('');
        }
      }

      // Gráfico de barras (top produtos pela métrica selecionada)
      renderEngagementCharts(filtered, periodDays, topN, search);
    }

    // Instâncias globais dos gráficos para destruir antes de re-renderizar
    let engChartInstances: Record<string, any> = {};
    let engChartModalInstance: any = null;
    let engChartData: Record<string, { labels: string[]; values: number[]; metric: typeof CHART_METRICS[0] }> = {};

    const CHART_METRICS = [
      { key: 'views', canvasId: 'eng-chart-views', label: 'Visualizações (detalhe)', color: '#0a8754', hoverColor: '#f16351' },
      { key: 'impressions', canvasId: 'eng-chart-impressions', label: 'Impressões', color: '#60d3ef', hoverColor: '#f16351' },
      { key: 'whatsapp_clicks', canvasId: 'eng-chart-whatsapp', label: 'Cliques WhatsApp', color: '#25D366', hoverColor: '#f16351' },
      { key: 'cart_adds', canvasId: 'eng-chart-cart', label: 'Adicionou Carrinho', color: '#f59e0b', hoverColor: '#f16351' },
      { key: 'orders', canvasId: 'eng-chart-orders', label: 'Pedidos via WA', color: '#0a8754', hoverColor: '#60d3ef' },
    ];

    function renderEngagementCharts(stats: any[], periodDays: number, topN: number = 10, search: string = '') {
      const filtered = search
        ? stats.filter((s: any) => String(s.product_name || s.product_id || '').toLowerCase().includes(search))
        : stats;

      // Destroi todos os gráficos anteriores
      Object.values(engChartInstances).forEach((chart: any) => {
        if (chart && typeof chart.destroy === 'function') chart.destroy();
      });
      engChartInstances = {};
      engChartData = {};

      CHART_METRICS.forEach((metric) => {
        const canvas = document.getElementById(metric.canvasId) as HTMLCanvasElement | null;
        if (!canvas) return;

        const sorted = [...filtered].sort((a, b) => (b[metric.key] || 0) - (a[metric.key] || 0)).slice(0, topN);
        const labels = sorted.map((s: any) => String(s.product_name || s.product_id).substring(0, 16));
        const values = sorted.map((s: any) => s[metric.key] || 0);
        const maxVal = Math.max(...values, 1);

        // Armazena dados para o modal
        engChartData[metric.key] = { labels, values, metric };

        const ctx = canvas.getContext('2d');
        const gradient = ctx ? ctx.createLinearGradient(0, 0, 0, canvas.height) : null;
        if (gradient) {
          gradient.addColorStop(0, metric.color);
          gradient.addColorStop(1, metric.color + '40');
        }

        const chart = new Chart(canvas, {
          type: 'bar',
          data: {
            labels,
            datasets: [
              {
                label: metric.label,
                data: values,
                backgroundColor: gradient || metric.color,
                borderColor: metric.color,
                borderWidth: 1,
                borderRadius: 4,
                hoverBackgroundColor: metric.hoverColor,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: {
              duration: 600,
              easing: 'easeOutQuart',
            },
            plugins: {
              legend: { display: false },
              title: {
                display: true,
                text: metric.label,
                font: {
                  size: 11,
                  weight: 'bold',
                  family: "'Archivo', 'Trebuchet MS', sans-serif",
                },
                color: '#04052d',
              },
              tooltip: {
                backgroundColor: '#04052d',
                titleFont: { size: 11, weight: 'bold' },
                bodyFont: { size: 10 },
                padding: 6,
                cornerRadius: 4,
                callbacks: {
                  label: (item: any) => item.dataset.label + ': ' + item.parsed.y,
                },
              },
            },
            scales: {
              x: {
                ticks: {
                  font: { size: 8, family: "'IBM Plex Mono', monospace" },
                  color: '#6b7280',
                  maxRotation: 45,
                  minRotation: 0,
                },
                grid: { display: false },
              },
              y: {
                beginAtZero: true,
                max: Math.ceil(maxVal * 1.1),
                ticks: {
                  font: { size: 9, family: "'IBM Plex Mono', monospace" },
                  color: '#6b7280',
                  precision: 0,
                },
                grid: {
                  color: 'rgba(10, 135, 84, 0.08)',
                },
              },
            },
            onClick: (_event: any, elements: any[]) => {
              if (elements.length > 0) {
                openChartModal(metric.key);
              }
            },
          },
        });

        engChartInstances[metric.key] = chart;

        // Click no canvas abre modal
        canvas.style.cursor = 'pointer';
        canvas.onclick = () => openChartModal(metric.key);
      });
    }

    function openChartModal(metricKey: string) {
      const modal = document.getElementById('eng-chart-modal');
      const titleEl = document.getElementById('eng-chart-modal-title');
      const modalCanvas = document.getElementById('eng-chart-modal-canvas') as HTMLCanvasElement | null;
      if (!modal || !modalCanvas) return;

      const data = engChartData[metricKey];
      if (!data) return;

      // Destroi gráfico anterior do modal
      if (engChartModalInstance) {
        engChartModalInstance.destroy();
        engChartModalInstance = null;
      }

      // Define título
      if (titleEl) titleEl.textContent = data.metric.label + ' — Top ' + data.values.length + ' produtos';

      // Mostra modal
      modal.classList.remove('hidden');

      // Cria gráfico ampliado
      const ctx = modalCanvas.getContext('2d');
      const gradient = ctx ? ctx.createLinearGradient(0, 0, 0, modalCanvas.height) : null;
      if (gradient) {
        gradient.addColorStop(0, data.metric.color);
        gradient.addColorStop(1, data.metric.color + '40');
      }

      engChartModalInstance = new Chart(modalCanvas, {
        type: 'bar',
        data: {
          labels: data.labels,
          datasets: [
            {
              label: data.metric.label,
              data: data.values,
              backgroundColor: gradient || data.metric.color,
              borderColor: data.metric.color,
              borderWidth: 1,
              borderRadius: 6,
              hoverBackgroundColor: data.metric.hoverColor,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: {
            duration: 600,
            easing: 'easeOutQuart',
          },
          plugins: {
            legend: { display: false },
            title: {
              display: true,
              text: data.metric.label + ' — Top ' + data.values.length + ' produtos',
              font: {
                size: 16,
                weight: 'bold',
                family: "'Archivo', 'Trebuchet MS', sans-serif",
              },
              color: '#04052d',
            },
            tooltip: {
              backgroundColor: '#04052d',
              titleFont: { size: 13, weight: 'bold' },
              bodyFont: { size: 12 },
              padding: 10,
              cornerRadius: 6,
              callbacks: {
                label: (item: any) => item.dataset.label + ': ' + item.parsed.y,
              },
            },
          },
          scales: {
            x: {
              ticks: {
                font: { size: 11, family: "'IBM Plex Mono', monospace" },
                color: '#6b7280',
                maxRotation: 45,
                minRotation: 0,
              },
              grid: { display: false },
            },
            y: {
              beginAtZero: true,
              ticks: {
                font: { size: 11, family: "'IBM Plex Mono', monospace" },
                color: '#6b7280',
                precision: 0,
              },
              grid: {
                color: 'rgba(10, 135, 84, 0.08)',
              },
            },
          },
        },
      });
    }

    function closeChartModal() {
      const modal = document.getElementById('eng-chart-modal');
      if (modal) modal.classList.add('hidden');
      if (engChartModalInstance) {
        engChartModalInstance.destroy();
        engChartModalInstance = null;
      }
    }

    function exportEngagementToCsv() {
      const data = lastEngagementFiltered.length ? lastEngagementFiltered : lastEngagementStats;
      const { period, category, chartMetric, topN } = lastEngagementParams;
      const METRIC_LABEL: Record<string, string> = {
        views: 'Visualizações (detalhe)',
        impressions: 'Impressões',
        whatsapp_clicks: 'Cliques WhatsApp',
        cart_adds: 'Adicionou Carrinho',
        orders: 'Pedidos via WA',
      };
      const metricLabel = METRIC_LABEL[chartMetric] || chartMetric;
      const rows: string[][] = [];
      rows.push(['Período', 'Categoria filtro', 'Métrica gráfico', 'Produto', 'Categoria', 'Impressões', 'Views (detalhe)', 'Cliques WhatsApp', 'Carrinho', 'Pedidos', 'CTR %', 'Última interação']);
      for (const s of data) {
        rows.push([
          `Últimos ${period} dias`,
          category || 'Todas',
          metricLabel,
          s.product_name || s.product_id,
          s.category || '-',
          String(s.impressions || 0),
          String(s.views || 0),
          String(s.whatsapp_clicks || 0),
          String(s.cart_adds || 0),
          String(s.orders || 0),
          String(s.ctr || 0),
          s.last_interaction ? new Date(s.last_interaction).toLocaleDateString('pt-BR') : '—',
        ]);
      }
      const csv = rows.map((r) =>
        r.map((v) => {
          const s = String(v);
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        }).join(';')
      ).join('\n');
      const bom = '\uFEFF';
      const blob = new Blob([bom + csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `engajamento-${period}dias-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('CSV exportado com sucesso!');
    }

    // Carregar dados iniciais
    loadEngagementStats();

    // Wire filtros
    periodSelect?.addEventListener('change', loadEngagementStats);
    topNSelect?.addEventListener('change', loadEngagementStats);
    searchInput?.addEventListener('input', loadEngagementStats);
    refreshBtn?.addEventListener('click', loadEngagementStats);
    const exportBtn = document.getElementById('eng-export-csv');
    exportBtn?.addEventListener('click', () => exportEngagementToCsv());

    // Modal de destaque do gráfico — fechar
    const chartModal = document.getElementById('eng-chart-modal');
    if (chartModal) {
      chartModal.querySelectorAll('[data-close-chart-modal]').forEach((el) => {
        el.addEventListener('click', closeChartModal);
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !chartModal.classList.contains('hidden')) {
          closeChartModal();
        }
      });
    }

    // Carrinho - botões de remover/alterar quantidade/fechar
    document.querySelectorAll<HTMLButtonElement>('[data-cart-remove]').forEach((btn) => {
      btn.addEventListener('click', () => removeCartItem(btn.dataset.cartRemove || ''));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-cart-dec]').forEach((btn) => {
      btn.addEventListener('click', () => changeCartQty(btn.dataset.cartDec || '', -1));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-cart-inc]').forEach((btn) => {
      btn.addEventListener('click', () => changeCartQty(btn.dataset.cartInc || '', 1));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-close-cart]').forEach((btn) => {
      btn.addEventListener('click', () => { cartOpen = false; renderApp(); });
    });
    const openCartBtn = document.getElementById('open-cart-btn');
    if (openCartBtn) {
      openCartBtn.addEventListener('click', () => { cartOpen = true; renderApp(); });
    }
  }
}

// Fecha drawers com Esc (listener único, fora do re-render)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (detailOpen) {
    detailOpen = false;
    detailProductId = null;
    renderApp();
    return;
  }
  if (cartOpen) {
    cartOpen = false;
    renderApp();
  }
});
