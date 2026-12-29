-- Segurança: a resposta pública do cardápio (rpc_get_cardapio_empresa) devolvia o cardapio_config inteiro,
-- menos os alertas do gestor. Mas ela também trazia dados internos que o visitante não precisa:
--   resumo_geral            -> WhatsApp (número pessoal) do gestor que recebe o resumo diário
--   whatsapp_ia_orientacoes -> instruções internas da IA de atendimento
--   whatsapp_ia_limite_dia  -> limite interno de uso da IA
-- A página pública do cardápio não usa nenhuma dessas chaves; a tela administrativa lê direto da tabela
-- empresas (usuário logado), então não é afetada.
create or replace function public.rpc_get_cardapio_empresa(p_slug text)
 returns table(id uuid, nome text, logo_url text, cardapio_config jsonb)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select id, nome, logo_url,
         (cardapio_config - 'alertas_gestor' - 'resumo_geral' - 'whatsapp_ia_orientacoes' - 'whatsapp_ia_limite_dia') as cardapio_config
  from empresas
  where cardapio_slug = p_slug and cardapio_ativo = true
  limit 1;
$function$;
