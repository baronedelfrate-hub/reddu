-- Estorno de Pix do cardápio digital (Cielo): novo status de pagamento + auditoria.
ALTER TABLE public.pedidos_cardapio DROP CONSTRAINT IF EXISTS pedidos_cardapio_status_pagamento_check;
ALTER TABLE public.pedidos_cardapio ADD CONSTRAINT pedidos_cardapio_status_pagamento_check
  CHECK (status_pagamento IN ('nao_aplicavel','pendente','pago','expirado','falhou','estornado'));

ALTER TABLE public.pedidos_cardapio
  ADD COLUMN IF NOT EXISTS estornado_em timestamptz,
  ADD COLUMN IF NOT EXISTS estornado_valor numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estornado_por uuid,
  ADD COLUMN IF NOT EXISTS estorno_iniciado_em timestamptz;
