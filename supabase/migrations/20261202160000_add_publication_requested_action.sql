-- Ação solicitada pelo lojista ao pedir publicação/ativação/desativação de um produto.
-- Valores:
--   publish    -> publicar produto novo (ativar + visível)
--   activate   -> ativar produto existente
--   deactivate -> desativar produto existente
--   update     -> apenas atualizar conteúdo, mantendo o status atual

ALTER TABLE publication_requests
    ADD COLUMN IF NOT EXISTS requested_action TEXT NOT NULL DEFAULT 'publish';

-- Backfill defensivo (linhas antigas recebem 'publish' pelo DEFAULT)
UPDATE publication_requests
   SET requested_action = 'publish'
 WHERE requested_action IS NULL
    OR requested_action NOT IN ('publish', 'activate', 'deactivate', 'update');

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'publication_requests_requested_action_check'
  ) THEN
    ALTER TABLE publication_requests
      ADD CONSTRAINT publication_requests_requested_action_check
      CHECK (requested_action IN ('publish', 'activate', 'deactivate', 'update'));
  END IF;
END $$;

COMMENT ON COLUMN publication_requests.requested_action IS
  'Ação pedida pelo lojista: publish | activate | deactivate | update';
