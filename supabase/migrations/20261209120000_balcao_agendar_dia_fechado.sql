-- Pedidos Balcão: a equipe da loja pode agendar em dia/horário fora do expediente (ex.: domingo, combinado com o cliente).
-- O cardápio público (cliente sem login na loja) continua bloqueado: "A loja não atende nesse dia da semana" /
-- "Escolha um horário entre X e Y". A antecedência mínima continua valendo para todos.
--
-- A regra: quem está logado e pertence à própria empresa do pedido (usuarios.empresa_id = p_empresa_id) pula só a
-- verificação de dia/horário de funcionamento. Aplicada por patch na definição atual da função de 10 parâmetros
-- (a mesma que o Pedidos Balcão chama), sem reescrever o resto; falha se a definição não tiver o formato esperado.
--
-- Para desfazer: reaplicar a definição anterior de rpc_criar_pedido_cardapio(... , p_taxa_entrega numeric)
-- sem a variável v_equipe e com "IF v_horario IS NOT NULL THEN".

do $mig$
declare
  v_oid oid := 'public.rpc_criar_pedido_cardapio(uuid,text,text,text,text,text,jsonb,timestamp with time zone,text,numeric)'::regprocedure;
  v_def text;
  v_novo text;
  v_decl constant text := '  v_horario jsonb;';
  v_cond constant text := '    IF v_horario IS NOT NULL THEN';
begin
  v_def := pg_get_functiondef(v_oid);

  if position('v_equipe' in v_def) > 0 then
    raise notice 'Função já está com a liberação da equipe; nada a fazer.';
    return;
  end if;

  if (length(v_def) - length(replace(v_def, v_decl, ''))) / length(v_decl) <> 1
     or (length(v_def) - length(replace(v_def, v_cond, ''))) / length(v_cond) <> 1 then
    raise exception 'Definição de rpc_criar_pedido_cardapio fora do formato esperado; nada foi alterado.';
  end if;

  v_novo := replace(v_def, v_decl, v_decl || E'\n  v_equipe boolean := false;');
  v_novo := replace(v_novo, v_cond,
    E'    v_equipe := auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM usuarios WHERE id = auth.uid() AND empresa_id = p_empresa_id);\n'
    || '    IF v_horario IS NOT NULL AND NOT v_equipe THEN');

  execute v_novo;
end
$mig$;
