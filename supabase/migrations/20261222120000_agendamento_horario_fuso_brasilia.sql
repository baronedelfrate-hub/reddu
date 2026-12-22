-- Corrige a validação do horário de agendamento no cardápio público: a função comparava a hora do agendamento
-- em UTC (p_data_agendamento::time), então um pedido para 17:00 de Brasília virava 20:00 e era recusado com
-- "Escolha um horário entre 09:00 e 19:30" (qualquer horário a partir de 16:30 falhava). O dia da semana
-- (extract dow) tinha o mesmo problema. Agora os dois usam o fuso America/Sao_Paulo.
--
-- Aplicada por patch na definição atual da função de 10 parâmetros (a mesma que o cardápio e o Pedidos Balcão
-- chamam), sem reescrever o resto; falha se a definição não tiver o formato esperado.
--
-- Para desfazer: reaplicar a definição anterior, com "v_hora := p_data_agendamento::time;" e
-- "extract(dow from p_data_agendamento)::text".

do $mig$
declare
  v_oid oid := 'public.rpc_criar_pedido_cardapio(uuid,text,text,text,text,text,jsonb,timestamp with time zone,text,numeric)'::regprocedure;
  v_def text;
  v_novo text;
  v_hora constant text := 'v_hora := p_data_agendamento::time;';
  v_dow constant text := 'extract(dow from p_data_agendamento)::text';
begin
  v_def := pg_get_functiondef(v_oid);

  if position('America/Sao_Paulo' in v_def) > 0 then
    raise notice 'Função já usa o fuso de Brasília; nada a fazer.';
    return;
  end if;

  if (length(v_def) - length(replace(v_def, v_hora, ''))) / length(v_hora) <> 1
     or (length(v_def) - length(replace(v_def, v_dow, ''))) / length(v_dow) <> 1 then
    raise exception 'Definição de rpc_criar_pedido_cardapio fora do formato esperado; nada foi alterado.';
  end if;

  v_novo := replace(v_def, v_hora, 'v_hora := (p_data_agendamento AT TIME ZONE ''America/Sao_Paulo'')::time;');
  v_novo := replace(v_novo, v_dow, 'extract(dow from (p_data_agendamento AT TIME ZONE ''America/Sao_Paulo''))::text');

  execute v_novo;
end
$mig$;
