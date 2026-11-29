-- Prospecção comercial (Fase 1): cadastro de estabelecimentos a prospectar, funil, campanhas,
-- histórico de mensagens e configuração do assistente comercial (horário, catálogo de revenda, condições).
-- O envio pelo WhatsApp é assistido nesta fase; a integração com a API oficial vem depois.

create table if not exists public.prospeccao_config (
  empresa_id uuid primary key references public.empresas(id) on delete cascade,
  ativa boolean not null default true,
  dias_semana smallint[] not null default '{1,2,3,4,5}'
    check (dias_semana <@ array[0,1,2,3,4,5,6]::smallint[]),
  hora_inicio time not null default '09:00',
  hora_fim time not null default '17:30',
  meta_semanal integer not null default 20 check (meta_semanal between 1 and 500),
  tamanho_campanha integer not null default 10 check (tamanho_campanha between 1 and 100),
  max_lembretes integer not null default 1 check (max_lembretes between 0 and 3),
  telefone_aviso text check (telefone_aviso is null or telefone_aviso ~ '^55[0-9]{10,11}$'),
  primeira_mensagem text check (primeira_mensagem is null or length(primeira_mensagem) <= 2000),
  condicoes_revenda text check (condicoes_revenda is null or length(condicoes_revenda) <= 3000),
  condicoes_parceiro text check (condicoes_parceiro is null or length(condicoes_parceiro) <= 3000),
  faq text check (faq is null or length(faq) <= 6000),
  regras_extras text check (regras_extras is null or length(regras_extras) <= 3000),
  catalogo_url text check (catalogo_url is null or catalogo_url ~* '^https://'),
  updated_at timestamptz not null default now()
);

create table if not exists public.prospeccao_produtos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  nome text not null check (length(nome) between 1 and 120),
  descricao text check (descricao is null or length(descricao) <= 500),
  preco_revenda numeric(12,2) check (preco_revenda is null or preco_revenda >= 0),
  ativo boolean not null default true,
  ordem integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.prospeccao_campanhas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  nome text not null check (length(nome) between 1 and 120),
  status text not null default 'ativa' check (status in ('ativa', 'concluida')),
  created_at timestamptz not null default now(),
  concluida_em timestamptz
);

create table if not exists public.prospectos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  nome text not null check (length(nome) between 1 and 160),
  tipo text not null default 'mercadinho'
    check (tipo in ('mercadinho', 'mercado_condominio', 'mercado_autonomo', 'minimercado', 'outro')),
  telefone text not null check (telefone ~ '^55[0-9]{10,11}$'),
  responsavel text check (responsavel is null or length(responsavel) <= 120),
  cidade text check (cidade is null or length(cidade) <= 80),
  bairro text check (bairro is null or length(bairro) <= 80),
  observacoes text check (observacoes is null or length(observacoes) <= 2000),
  origem text not null default 'manual',
  etapa text not null default 'novo'
    check (etapa in ('novo', 'abordado', 'respondeu', 'interessado', 'catalogo_enviado', 'negociacao', 'cliente', 'sem_interesse', 'nao_contatar')),
  campanha_id uuid references public.prospeccao_campanhas(id) on delete set null,
  precisa_retorno boolean not null default false,
  lembretes_enviados integer not null default 0,
  ultima_intencao text,
  ultimo_contato_em timestamptz,
  ultima_resposta_em timestamptz,
  opt_out boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (empresa_id, telefone)
);

create table if not exists public.prospeccao_mensagens (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  prospecto_id uuid not null references public.prospectos(id) on delete cascade,
  direcao text not null check (direcao in ('enviada', 'recebida', 'sugerida')),
  conteudo text not null check (length(conteudo) between 1 and 4000),
  origem text not null default 'manual' check (origem in ('manual', 'ia', 'sistema')),
  intencao text,
  created_at timestamptz not null default now()
);

create index if not exists prospectos_empresa_etapa_idx on public.prospectos (empresa_id, etapa);
create index if not exists prospectos_campanha_idx on public.prospectos (campanha_id);
create index if not exists prospeccao_mensagens_prospecto_idx on public.prospeccao_mensagens (prospecto_id, created_at);
create index if not exists prospeccao_produtos_empresa_idx on public.prospeccao_produtos (empresa_id, ordem);

alter table public.prospeccao_config enable row level security;
alter table public.prospeccao_produtos enable row level security;
alter table public.prospeccao_campanhas enable row level security;
alter table public.prospectos enable row level security;
alter table public.prospeccao_mensagens enable row level security;

drop policy if exists prospeccao_config_empresa on public.prospeccao_config;
create policy prospeccao_config_empresa on public.prospeccao_config
  for all to authenticated
  using (empresa_id = public.get_user_empresa_id())
  with check (empresa_id = public.get_user_empresa_id());

drop policy if exists prospeccao_produtos_empresa on public.prospeccao_produtos;
create policy prospeccao_produtos_empresa on public.prospeccao_produtos
  for all to authenticated
  using (empresa_id = public.get_user_empresa_id())
  with check (empresa_id = public.get_user_empresa_id());

drop policy if exists prospeccao_campanhas_empresa on public.prospeccao_campanhas;
create policy prospeccao_campanhas_empresa on public.prospeccao_campanhas
  for all to authenticated
  using (empresa_id = public.get_user_empresa_id())
  with check (empresa_id = public.get_user_empresa_id());

drop policy if exists prospectos_empresa on public.prospectos;
create policy prospectos_empresa on public.prospectos
  for all to authenticated
  using (empresa_id = public.get_user_empresa_id())
  with check (
    empresa_id = public.get_user_empresa_id()
    and (campanha_id is null or exists (
      select 1 from public.prospeccao_campanhas c where c.id = campanha_id and c.empresa_id = prospectos.empresa_id))
  );

drop policy if exists prospeccao_mensagens_empresa on public.prospeccao_mensagens;
create policy prospeccao_mensagens_empresa on public.prospeccao_mensagens
  for all to authenticated
  using (empresa_id = public.get_user_empresa_id())
  with check (
    empresa_id = public.get_user_empresa_id()
    and exists (select 1 from public.prospectos p where p.id = prospecto_id and p.empresa_id = prospeccao_mensagens.empresa_id)
  );

revoke all on public.prospeccao_config, public.prospeccao_produtos, public.prospeccao_campanhas,
  public.prospectos, public.prospeccao_mensagens from anon;
grant select, insert, update, delete on public.prospeccao_config, public.prospeccao_produtos,
  public.prospeccao_campanhas, public.prospectos, public.prospeccao_mensagens to authenticated;

-- Para desfazer: drop table public.prospeccao_mensagens; drop table public.prospectos;
--   drop table public.prospeccao_campanhas; drop table public.prospeccao_produtos; drop table public.prospeccao_config;
