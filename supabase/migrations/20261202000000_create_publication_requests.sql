-- Publication Requests Table
-- Gerencia solicitações de publicação de produtos (lojista solicita, prestador aprova/rejeita)

CREATE TABLE IF NOT EXISTS publication_requests (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    requested_by TEXT NOT NULL DEFAULT 'lojista',
    requested_at TIMESTAMPTZ DEFAULT now(),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Colunas de controle de publicação (fluxo publicação-histórico)
ALTER TABLE publication_requests
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

ALTER TABLE publication_requests
    ADD COLUMN IF NOT EXISTS publish_note TEXT;

-- Índice para evitar múltiplas solicitações pendentes do mesmo produto
CREATE UNIQUE INDEX IF NOT EXISTS idx_publication_requests_product_pending
    ON publication_requests(product_id)
    WHERE status = 'pending';

-- Índice para consultas do prestador
CREATE INDEX IF NOT EXISTS idx_publication_requests_status
    ON publication_requests(status);

-- RLS
ALTER TABLE publication_requests ENABLE ROW LEVEL SECURITY;

-- Leitura pública de solicitações pendentes (prestador via service_role)
CREATE POLICY "Authenticated users can read publication_requests"
    ON publication_requests FOR SELECT
    TO authenticated
    USING (true);

-- Lojista pode criar solicitações
CREATE POLICY "Authenticated users can insert publication_requests"
    ON publication_requests FOR INSERT
    TO authenticated
    WITH CHECK (true);

-- Prestador pode atualizar (aprovar/rejeitar) via service_role no backend
CREATE POLICY "Authenticated users can update publication_requests"
    ON publication_requests FOR UPDATE
    TO authenticated
    USING (true)
    WITH CHECK (true);

-- Trigger updated_at
CREATE TRIGGER update_publication_requests_updated_at
    BEFORE UPDATE ON publication_requests
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
