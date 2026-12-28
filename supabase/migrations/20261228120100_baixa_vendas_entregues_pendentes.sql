-- Correção única: dá baixa nas vendas de pedidos já ENTREGUES que ficaram pendentes
-- (empresa Tô Coxinha). data_baixa = data/hora em que o pedido foi marcado como
-- ENTREGUE. O pedido nº 78 fica de fora (baixa feita pelo responsável).
-- Não mexe em pedido online com pagamento não confirmado nem em venda cancelada.
with alvo as (
  select p.id as pedido_id, p.venda_id,
         coalesce(
           (select max(h.criado_em) from pedidos_cardapio_status_historico h
             where h.pedido_id = p.id and h.status = 'ENTREGUE'),
           p.updated_at) as entregue_em,
         case lower(coalesce(p.forma_pagamento_online, p.pagamento_entrega_tipo, ''))
           when 'pix' then 'pix' when 'dinheiro' then 'dinheiro' when 'cartao' then 'cartao'
           else null end as forma
    from pedidos_cardapio p
    join vendas v on v.id = p.venda_id
   where p.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and p.status = 'ENTREGUE'
     and p.numero_pedido <> 78
     and v.financeiro_baixado is not true
     and v.status is distinct from 'CANCELADO'
     and not (p.forma_pagamento_online is not null and p.status_pagamento is distinct from 'pago')
),
v_up as (
  update vendas v set
    financeiro_baixado = true,
    data_baixa = a.entregue_em,
    forma_pagamento = case
      when a.forma is not null and lower(coalesce(v.forma_pagamento, 'a combinar')) in ('a combinar', 'nao_informado') then a.forma
      else v.forma_pagamento end
  from alvo a
  where v.id = a.venda_id
  returning v.id
)
update movimentacoes m set
  financeiro_baixado = true,
  data_baixa = a.entregue_em
from alvo a
where m.venda_id = a.venda_id and m.financeiro_baixado is not true;
