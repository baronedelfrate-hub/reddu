-- Corrige a ordem dos candidatos: antes o corte de limite pegava a ordem alfabética da resposta;
-- agora vêm os mais recentes primeiro.
create or replace function public.rpc_candidatos_aprendizado(p_limite int default 30)
returns table (mensagem_id uuid, pergunta text, resposta text, origem text, quando timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  with emp as (select public.get_user_empresa_id() as id),
  humanas as (
    select m.id, m.conversa_id, m.timestamp_mensagem as t, m.origem, btrim(m.conteudo) as resposta
    from public.whatsapp_mensagens m, emp
    where m.empresa_id = emp.id
      and m.from_me
      and m.origem in ('celular', 'painel')
      and m.tipo = 'text'
      and length(btrim(coalesce(m.conteudo, ''))) between 15 and 700
      and btrim(m.conteudo) !~ '^\['
      and btrim(m.conteudo) !~* '^(\*?not[ií]cia boa|\*?tudo certo|\*?obaa|\*?pedido #)'
      and m.timestamp_mensagem > now() - interval '60 days'
  ),
  em_massa as (
    select resposta from humanas group by resposta having count(distinct conversa_id) >= 3
  ),
  pares as (
    select h.id, h.origem, h.t, h.resposta, p.pergunta
    from humanas h
    cross join lateral (
      select btrim(c.conteudo) as pergunta
      from public.whatsapp_mensagens c
      where c.conversa_id = h.conversa_id
        and c.origem = 'cliente'
        and c.tipo = 'text'
        and c.timestamp_mensagem < h.t
        and c.timestamp_mensagem > h.t - interval '30 minutes'
        and length(btrim(coalesce(c.conteudo, ''))) >= 4
        and btrim(c.conteudo) !~ '^\['
      order by c.timestamp_mensagem desc
      limit 1
    ) p
    where h.resposta not in (select resposta from em_massa)
      and not exists (
        select 1 from public.ia_aprendizados a, emp
        where a.empresa_id = emp.id and a.mensagem_resposta_id = h.id
      )
  )
  select u.id, u.pergunta, u.resposta, u.origem, u.t
  from (
    select distinct on (resposta) id, pergunta, resposta, origem, t
    from pares
    order by resposta, t desc
  ) u
  order by u.t desc
  limit greatest(1, least(coalesce(p_limite, 30), 100));
$$;

revoke all on function public.rpc_candidatos_aprendizado(int) from anon, public;
grant execute on function public.rpc_candidatos_aprendizado(int) to authenticated;
