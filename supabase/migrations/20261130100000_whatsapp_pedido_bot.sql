-- Etapa 2 do "pedido pelo WhatsApp": estado da coleta do pedido por conversa (quantas perguntas o robô já fez,
-- se o pedido já foi criado, e a rodada de "atendente" a que pertence). Só a função do robô (service role) escreve;
-- a equipe da empresa pode ler. A liga/desliga fica em empresas.cardapio_config.whatsapp_pedido_ia_ativo.

create table if not exists public.whatsapp_pedido_bot_estado (
  conversa_id uuid primary key references public.whatsapp_conversas(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  solicitado_em timestamptz,
  perguntas integer not null default 0 check (perguntas >= 0),
  ultima_pergunta_em timestamptz,
  status text not null default 'coletando' check (status in ('coletando', 'criado', 'humano')),
  pedido_id uuid references public.pedidos_cardapio(id) on delete set null,
  pedido_criado_em timestamptz,
  motivo text check (motivo is null or length(motivo) <= 300),
  updated_at timestamptz not null default now()
);

create index if not exists whatsapp_pedido_bot_estado_empresa_idx on public.whatsapp_pedido_bot_estado (empresa_id, updated_at desc);

alter table public.whatsapp_pedido_bot_estado enable row level security;

drop policy if exists whatsapp_pedido_bot_estado_leitura on public.whatsapp_pedido_bot_estado;
create policy whatsapp_pedido_bot_estado_leitura on public.whatsapp_pedido_bot_estado
  for select to authenticated
  using (empresa_id = public.get_user_empresa_id());

revoke all on public.whatsapp_pedido_bot_estado from anon, authenticated;
grant select on public.whatsapp_pedido_bot_estado to authenticated;

-- Para desfazer: drop table public.whatsapp_pedido_bot_estado;
