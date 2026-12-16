-- Origem de cada mensagem do WhatsApp, para separar o que o robô/sistema enviou
-- do que um atendente escreveu (painel ou direto no celular). Base para o
-- aprendizado supervisionado do robô. Mensagens antigas ficam sem origem (NULL).
alter table public.whatsapp_mensagens
  add column if not exists origem text;

alter table public.whatsapp_mensagens
  drop constraint if exists whatsapp_mensagens_origem_check;

alter table public.whatsapp_mensagens
  add constraint whatsapp_mensagens_origem_check
  check (origem is null or origem in ('cliente', 'robo', 'sistema', 'campanha', 'painel', 'celular'));

create index if not exists whatsapp_mensagens_origem_idx
  on public.whatsapp_mensagens (empresa_id, origem, created_at desc)
  where origem is not null;
