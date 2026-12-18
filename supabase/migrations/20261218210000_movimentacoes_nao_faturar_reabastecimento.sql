-- Permite deixar uma transferência para mercado (Venda Direta) fora do faturamento de reabastecimento,
-- sem apagá-la nem mexer no estoque: a prévia do Pedido de Reabastecimento ignora as marcadas.
ALTER TABLE public.movimentacoes
  ADD COLUMN IF NOT EXISTS nao_faturar_reabastecimento boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.movimentacoes.nao_faturar_reabastecimento IS
  'true = esta transferência para o mercado não entra na prévia/pedido de reabastecimento (marcada pela equipe).';
