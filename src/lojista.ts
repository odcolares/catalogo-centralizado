// Entry da versão LOJISTA/PRESTADOR — carrega catálogo vivo do Supabase.
// Fallback para o JSON estático quando a API não estiver disponível (ex.: build sem servidor).
import fallback from '../catalog-data.json';
import { initApp, type CatalogData } from './app';

async function boot() {
  try {
    const res = await fetch('/api/admin/catalog', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.categories)) {
        initApp(data as CatalogData, 'lojista');
        return;
      }
    }
  } catch (err) {
    console.warn('[Lojista] Falha ao carregar catálogo vivo, usando fallback estático:', err);
  }
  initApp(fallback as CatalogData, 'lojista');
}

boot();
