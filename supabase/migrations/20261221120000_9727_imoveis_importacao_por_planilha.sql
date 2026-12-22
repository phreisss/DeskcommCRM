-- manifest: **Importação de imóveis por planilha — ticket M04 de docs/imobiliario/tickets.md.** Redefine `fn_imobiliario_provisionar()` para somar `imoveis_importacoes`: cada planilha de imóveis que o gestor enviou — quando, quem (`enviado_por_user_id`, FK para `auth.users`, `on delete set null`), o nome do arquivo e o resultado (total de linhas, criados, atualizados, com erro e as primeiras 100 linhas recusadas, com o motivo). A tela de Imóveis lê a lista "Últimas importações" pela sessão (RLS da imobiliária); só o servidor grava (sem UPDATE nem para o service role: o registro é do que aconteceu). A gravação de cada linha continua em `fn_imobiliario_salvar`, sem mudança. Sem gatilho novo; sem ligação com contato, então fora da cascata de LGPD. Também tira da provisionadora o insert em `modulo_secoes_lgpd` que a 9726 pôs lá (tabela do núcleo: a regra 3 da D4 da ADR-0002 reprovava) e o põe em `fn_imobiliario_declarar_secoes_lgpd()`, chamada por ela, no molde do financeiro e da lista de espera; o conteúdo declarado não muda. Reaplica a provisionadora onde o módulo já está instalado. Idempotente; espelho no apêndice do `baseline.sql`, que passa a ter a definição final da provisionadora aqui.

-- ---- imobiliário: a importação por planilha (migration 9727, M04) ----

-- ── As seções de LGPD do módulo, numa função própria ────────────────────────
-- Até a 9726 o insert em `modulo_secoes_lgpd` morava dentro da provisionadora,
-- e a regra 3 da D4 ("o corpo não escreve fora do módulo") reprovava: a tabela
-- é do núcleo. O molde da casa é o do financeiro e da lista de espera — uma
-- função `fn_<módulo>_declarar_secoes_lgpd()` que a provisionadora chama. O
-- conteúdo declarado é o mesmo da 9726.
create or replace function public.fn_imobiliario_declarar_secoes_lgpd()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  if to_regclass('public.imoveis_buscas') is null or to_regclass('public.imoveis_encaminhamentos') is null then
    return;
  end if;
  -- `do update`: reinstalar converge a declaração.
  insert into public.modulo_secoes_lgpd (modulo, tabela, ligacao, colunas, colunas_rotulo)
    values
      ('imobiliario', 'imoveis_buscas', 'organization_id = $1 and contact_id = $2', array['criterios'], '{}'::text[]),
      ('imobiliario', 'imoveis_encaminhamentos', 'organization_id = $1 and contact_id = $2', array['dados'], '{}'::text[])
    on conflict (modulo, tabela) do update
      set ligacao = excluded.ligacao, colunas = excluded.colunas, colunas_rotulo = excluded.colunas_rotulo;
end $f$;

revoke execute on function public.fn_imobiliario_declarar_secoes_lgpd() from public, anon, authenticated;
grant execute on function public.fn_imobiliario_declarar_secoes_lgpd() to service_role;

comment on function public.fn_imobiliario_declarar_secoes_lgpd() is
  'Declara as seções de LGPD do módulo imobiliário (imoveis_buscas.criterios e imoveis_encaminhamentos.dados) em modulo_secoes_lgpd (D8). Chamada pela provisionadora; sem as tabelas, não faz nada. Migration 9727.';

-- ── A provisionadora, agora com o registro das importações ─────────────────
-- Igual à da 9726, mais `imoveis_importacoes`: cada planilha de imóveis que o
-- gestor enviou (M04). Mesmas três regras da D4 da 9718. Tudo idempotente:
-- reinstalar não apaga nada.
create or replace function public.fn_imobiliario_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  create table if not exists public.imoveis_detalhes (
    product_id uuid not null,
    organization_id uuid not null references public.organizations(id) on delete cascade,

    finalidade text not null,
    tipo text not null,
    cidade text not null,
    bairro text,
    condominio_cents bigint,
    quartos smallint,
    suites smallint,
    vagas smallint,
    area_m2 numeric(10, 2),
    link text,
    status text not null default 'disponivel',

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint imoveis_detalhes_pkey primary key (product_id),
    constraint imoveis_detalhes_product_fkey
      foreign key (product_id) references public.catalog_products(id) on delete cascade,
    constraint imoveis_detalhes_finalidade_check
      check (finalidade in ('venda', 'aluguel', 'venda_e_aluguel')),
    constraint imoveis_detalhes_tipo_check
      check (tipo in ('casa', 'apartamento', 'cobertura', 'kitnet', 'terreno', 'chacara',
                      'sala_comercial', 'loja', 'galpao', 'outro')),
    constraint imoveis_detalhes_status_check
      check (status in ('disponivel', 'reservado', 'vendido', 'alugado', 'inativo')),
    constraint imoveis_detalhes_cidade_check
      check (char_length(btrim(cidade)) between 1 and 120),
    constraint imoveis_detalhes_bairro_check
      check (bairro is null or char_length(btrim(bairro)) between 1 and 120),
    constraint imoveis_detalhes_condominio_check
      check (condominio_cents is null or condominio_cents >= 0),
    constraint imoveis_detalhes_contagens_check
      check ((quartos is null or quartos between 0 and 99)
         and (suites is null or suites between 0 and 99)
         and (vagas is null or vagas between 0 and 99)),
    constraint imoveis_detalhes_area_check
      check (area_m2 is null or area_m2 > 0),
    constraint imoveis_detalhes_link_check
      check (link is null or (link ~* '^https?://' and char_length(link) <= 2000))
  );

  create index if not exists imoveis_detalhes_busca_idx
    on public.imoveis_detalhes (organization_id, status, cidade);

  -- A configuração do módulo: uma linha por imobiliária, criada quando o gestor
  -- muda algo. Sem linha = tudo no padrão (corretor NÃO cadastra).
  create table if not exists public.imobiliario_configuracoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    corretor_cadastra boolean not null default false,
    updated_at timestamptz not null default now(),
    constraint imobiliario_configuracoes_pkey primary key (organization_id)
  );

  -- M06: o número que envia o resumo ao corretor. Nulo = o mesmo número em
  -- que o cliente falou com a Lia. É o suporte à imobiliária com dois números
  -- (um para clientes, outro só de avisos). Apagar a conexão volta ao padrão.
  alter table public.imobiliario_configuracoes
    add column if not exists canal_do_resumo_id uuid
      references public.channel_sessions(id) on delete set null;

  -- M07: a confirmação do corretor e o repasse. DESLIGADO de fábrica: quem já
  -- usa o módulo não muda de comportamento. O gestor liga e escolhe o prazo do
  -- "ok", em minutos de horário comercial (5 a 240; padrão 15).
  alter table public.imobiliario_configuracoes
    add column if not exists repasse_ligado boolean not null default false;
  alter table public.imobiliario_configuracoes
    add column if not exists prazo_do_ok_minutos integer not null default 15;
  if not exists (select 1 from pg_constraint
                  where conname = 'imobiliario_configuracoes_prazo_check'
                    and conrelid = 'public.imobiliario_configuracoes'::regclass) then
    alter table public.imobiliario_configuracoes
      add constraint imobiliario_configuracoes_prazo_check
      check (prazo_do_ok_minutos between 5 and 240);
  end if;

  -- M03: a definição de cada campo personalizado, por imobiliária.
  create table if not exists public.imoveis_campos (
    id uuid not null default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    nome text not null,
    tipo text not null,
    opcoes text[],
    usar_na_busca boolean not null default false,
    posicao integer not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint imoveis_campos_pkey primary key (id),
    constraint imoveis_campos_nome_check
      check (char_length(btrim(nome)) between 1 and 60),
    constraint imoveis_campos_tipo_check
      check (tipo in ('sim_nao', 'numero', 'lista', 'texto')),
    -- Lista tem de 1 a 50 opções; os outros tipos, nenhuma.
    constraint imoveis_campos_opcoes_check
      check ((tipo = 'lista' and opcoes is not null and cardinality(opcoes) between 1 and 50)
          or (tipo <> 'lista' and opcoes is null)),
    -- Texto livre não vira filtro da busca do agente (ticket M03).
    constraint imoveis_campos_busca_check
      check (not (tipo = 'texto' and usar_na_busca))
  );

  create unique index if not exists imoveis_campos_nome_unico
    on public.imoveis_campos (organization_id, lower(btrim(nome)));

  -- M03: o valor de cada campo em cada imóvel — uma coluna por tipo, uma só preenchida.
  create table if not exists public.imoveis_valores (
    product_id uuid not null,
    campo_id uuid not null,
    organization_id uuid not null references public.organizations(id) on delete cascade,
    valor_bool boolean,
    valor_numero numeric,
    valor_texto text,
    updated_at timestamptz not null default now(),

    constraint imoveis_valores_pkey primary key (product_id, campo_id),
    constraint imoveis_valores_product_fkey
      foreign key (product_id) references public.imoveis_detalhes(product_id) on delete cascade,
    constraint imoveis_valores_campo_fkey
      foreign key (campo_id) references public.imoveis_campos(id) on delete cascade,
    constraint imoveis_valores_um_valor_check
      check (num_nonnulls(valor_bool, valor_numero, valor_texto) = 1),
    constraint imoveis_valores_texto_check
      check (valor_texto is null or char_length(btrim(valor_texto)) between 1 and 500)
  );

  -- A busca do agente (M05) filtra por campo e valor dentro da organização.
  create index if not exists imoveis_valores_campo_idx
    on public.imoveis_valores (organization_id, campo_id);

  -- M05: o que o cliente pediu à Lia e os imóveis que ela ofereceu. O M06 lê a
  -- última busca do contato para o resumo do corretor; o M08 casa as buscas
  -- com o imóvel novo. `codigos_oferecidos` é FOTOGRAFIA do que saiu naquela
  -- hora (o imóvel pode ser apagado ou trocar de código depois), nunca
  -- ponteiro consultado por item — por isso texto, e não FK.
  create table if not exists public.imoveis_buscas (
    id uuid not null default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contact_id uuid not null,
    lead_id uuid,
    criterios jsonb not null,
    codigos_oferecidos text[] not null default '{}',
    created_at timestamptz not null default now(),

    constraint imoveis_buscas_pkey primary key (id),
    constraint imoveis_buscas_contact_fkey
      foreign key (contact_id) references public.contacts(id) on delete cascade,
    constraint imoveis_buscas_lead_fkey
      foreign key (lead_id) references public.crm_leads(id) on delete set null,
    constraint imoveis_buscas_criterios_check
      check (jsonb_typeof(criterios) = 'object' and pg_column_size(criterios) <= 8192),
    constraint imoveis_buscas_codigos_check
      check (cardinality(codigos_oferecidos) <= 3)
  );

  create index if not exists imoveis_buscas_contato_idx
    on public.imoveis_buscas (organization_id, contact_id, created_at desc);
  create index if not exists imoveis_buscas_recentes_idx
    on public.imoveis_buscas (organization_id, created_at desc);
  create index if not exists imoveis_buscas_lead_idx
    on public.imoveis_buscas (lead_id) where lead_id is not null;

  -- M06: cada cliente que a Lia qualificou e passou a um corretor. `dados` é o
  -- que ela coletou (nome, prazo, financiamento, visita, ou o imóvel do
  -- proprietário na captação) — o resumo é montado com ele na hora do envio.
  -- `corretor_user_id` é quem recebeu a conversa; `resumo_enviado_em`, quando o
  -- resumo saiu (nulo enquanto espera o horário ou o corretor). O M07 soma o
  -- prazo e a confirmação do corretor a esta mesma linha.
  create table if not exists public.imoveis_encaminhamentos (
    id uuid not null default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contact_id uuid not null,
    lead_id uuid,
    conversation_id uuid,
    tipo text not null,
    dados jsonb not null,
    corretor_user_id uuid,
    canal_session_id uuid,
    enviar_em timestamptz not null,
    resumo_enviado_em timestamptz,
    created_at timestamptz not null default now(),

    constraint imoveis_encaminhamentos_pkey primary key (id),
    constraint imoveis_encaminhamentos_contact_fkey
      foreign key (contact_id) references public.contacts(id) on delete cascade,
    constraint imoveis_encaminhamentos_lead_fkey
      foreign key (lead_id) references public.crm_leads(id) on delete set null,
    constraint imoveis_encaminhamentos_conversation_fkey
      foreign key (conversation_id) references public.conversations(id) on delete set null,
    constraint imoveis_encaminhamentos_corretor_fkey
      foreign key (corretor_user_id) references auth.users(id) on delete set null,
    constraint imoveis_encaminhamentos_canal_fkey
      foreign key (canal_session_id) references public.channel_sessions(id) on delete set null,
    constraint imoveis_encaminhamentos_tipo_check
      check (tipo in ('compra', 'aluguel', 'captacao')),
    constraint imoveis_encaminhamentos_dados_check
      check (jsonb_typeof(dados) = 'object' and pg_column_size(dados) <= 8192)
  );

  create index if not exists imoveis_encaminhamentos_contato_idx
    on public.imoveis_encaminhamentos (organization_id, contact_id, created_at desc);
  create index if not exists imoveis_encaminhamentos_pendentes_idx
    on public.imoveis_encaminhamentos (organization_id, enviar_em) where resumo_enviado_em is null;
  create index if not exists imoveis_encaminhamentos_lead_idx
    on public.imoveis_encaminhamentos (lead_id) where lead_id is not null;

  -- M07: o "ok" do corretor. `confirmado_em`, quando ele respondeu;
  -- `repassado_em`, quando o prazo venceu e o cliente passou ao próximo corretor
  -- ou ficou sem dono. O vencimento NÃO é gravado: é calculado na conferência, a
  -- partir do envio do resumo e do prazo atual da configuração — mudar o prazo
  -- vale na hora. O número do corretor NÃO é copiado para cá: o "ok" é
  -- reconhecido pelo WhatsApp do perfil do membro (`user_organizations.
  -- whatsapp_e164`), e `corretor_user_id` já diz quem recebeu. Telefone numa
  -- tabela ligada ao contato entraria na cascata de LGPD sem necessidade.
  alter table public.imoveis_encaminhamentos add column if not exists confirmado_em timestamptz;
  alter table public.imoveis_encaminhamentos add column if not exists repassado_em timestamptz;

  -- LGPD (D8): o que é da PESSOA nestas duas tabelas mora num jsonb — o que o
  -- cliente pediu à Lia (`criterios`) e o que ele contou na qualificação
  -- (`dados`: nome, prazo, financiamento, visita e, na captação, o endereço do
  -- imóvel dele). A seção declarada em `modulo_secoes_lgpd` anula a coluna ao
  -- anonimizar o contato e preserva a linha; para isso ela precisa aceitar nulo.
  alter table public.imoveis_buscas alter column criterios drop not null;
  alter table public.imoveis_encaminhamentos alter column dados drop not null;
  -- A declaração nasce com as tabelas (o molde do financeiro e da lista de
  -- espera): instalação sem o módulo não tem seção nenhuma do imobiliário. Ela
  -- mora numa função à parte porque `modulo_secoes_lgpd` é do núcleo, e o corpo
  -- de uma provisionadora só escreve no schema DELA (ADR-0002 D4, medido em
  -- `tests/invariants/molde-de-provisionadora.ts`).
  perform public.fn_imobiliario_declarar_secoes_lgpd();

  -- A pergunta de cada mensagem recebida: este corretor tem resumo esperando "ok"?
  create index if not exists imoveis_encaminhamentos_aguardando_ok_idx
    on public.imoveis_encaminhamentos (organization_id, corretor_user_id)
    where resumo_enviado_em is not null and confirmado_em is null and repassado_em is null;

  -- M04: cada planilha de imóveis que o gestor enviou — quando, quem, o nome do
  -- arquivo e o resultado. `erros` é a lista das linhas recusadas (linha e
  -- motivo), cortada em 100 para a linha não crescer sem teto: o resultado
  -- completo a pessoa já viu na tela na hora do envio. Os números são do
  -- resultado inteiro, não da lista cortada.
  create table if not exists public.imoveis_importacoes (
    id uuid not null default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    enviado_por_user_id uuid,
    arquivo text not null,
    total_linhas integer not null default 0,
    criados integer not null default 0,
    atualizados integer not null default 0,
    com_erro integer not null default 0,
    erros jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),

    constraint imoveis_importacoes_pkey primary key (id),
    constraint imoveis_importacoes_enviado_por_fkey
      foreign key (enviado_por_user_id) references auth.users(id) on delete set null,
    constraint imoveis_importacoes_arquivo_check
      check (char_length(arquivo) between 1 and 255),
    constraint imoveis_importacoes_numeros_check
      check (total_linhas >= 0 and criados >= 0 and atualizados >= 0 and com_erro >= 0),
    constraint imoveis_importacoes_erros_check
      check (jsonb_typeof(erros) = 'array' and jsonb_array_length(erros) <= 100)
  );

  create index if not exists imoveis_importacoes_recentes_idx
    on public.imoveis_importacoes (organization_id, created_at desc);

  alter table public.imoveis_detalhes enable row level security;
  alter table public.imobiliario_configuracoes enable row level security;
  alter table public.imoveis_campos enable row level security;
  alter table public.imoveis_valores enable row level security;
  alter table public.imoveis_buscas enable row level security;
  alter table public.imoveis_encaminhamentos enable row level security;
  alter table public.imoveis_importacoes enable row level security;

  drop policy if exists imoveis_detalhes_select on public.imoveis_detalhes;
  create policy imoveis_detalhes_select
    on public.imoveis_detalhes
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  -- Cadastrar e editar: manager/admin, ou o corretor com a permissão ligada.
  drop policy if exists imoveis_detalhes_insert on public.imoveis_detalhes;
  create policy imoveis_detalhes_insert
    on public.imoveis_detalhes
    for insert with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    );

  drop policy if exists imoveis_detalhes_update on public.imoveis_detalhes;
  create policy imoveis_detalhes_update
    on public.imoveis_detalhes
    for update using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    ) with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    );

  -- Apagar continua de manager: a permissão do ticket é de cadastrar, não de apagar.
  drop policy if exists imoveis_detalhes_delete on public.imoveis_detalhes;
  create policy imoveis_detalhes_delete
    on public.imoveis_detalhes
    for delete using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  drop policy if exists imobiliario_configuracoes_select on public.imobiliario_configuracoes;
  create policy imobiliario_configuracoes_select
    on public.imobiliario_configuracoes
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  drop policy if exists imobiliario_configuracoes_insert on public.imobiliario_configuracoes;
  create policy imobiliario_configuracoes_insert
    on public.imobiliario_configuracoes
    for insert with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  drop policy if exists imobiliario_configuracoes_update on public.imobiliario_configuracoes;
  create policy imobiliario_configuracoes_update
    on public.imobiliario_configuracoes
    for update using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    ) with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  -- Campos: toda a imobiliária lê (o formulário do corretor liberado precisa
  -- deles); criar, mudar e apagar é do gestor.
  drop policy if exists imoveis_campos_select on public.imoveis_campos;
  create policy imoveis_campos_select
    on public.imoveis_campos
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  drop policy if exists imoveis_campos_insert on public.imoveis_campos;
  create policy imoveis_campos_insert
    on public.imoveis_campos
    for insert with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  drop policy if exists imoveis_campos_update on public.imoveis_campos;
  create policy imoveis_campos_update
    on public.imoveis_campos
    for update using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    ) with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  drop policy if exists imoveis_campos_delete on public.imoveis_campos;
  create policy imoveis_campos_delete
    on public.imoveis_campos
    for delete using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  -- Valores: são parte do imóvel — escreve quem pode cadastrar imóvel.
  drop policy if exists imoveis_valores_select on public.imoveis_valores;
  create policy imoveis_valores_select
    on public.imoveis_valores
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  drop policy if exists imoveis_valores_insert on public.imoveis_valores;
  create policy imoveis_valores_insert
    on public.imoveis_valores
    for insert with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    );

  drop policy if exists imoveis_valores_update on public.imoveis_valores;
  create policy imoveis_valores_update
    on public.imoveis_valores
    for update using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    ) with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    );

  drop policy if exists imoveis_valores_delete on public.imoveis_valores;
  create policy imoveis_valores_delete
    on public.imoveis_valores
    for delete using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_imobiliario_posso_cadastrar(organization_id)
    );

  -- Buscas: a imobiliária lê (o corretor vê o que o cliente pediu). Ninguém
  -- grava pela sessão: quem grava é a ferramenta da Lia, no servidor.
  -- Encaminhamentos: a imobiliária lê (o gestor vê quem recebeu cada cliente).
  -- Ninguém grava pela sessão: quem grava é a ferramenta da Lia e o envio do
  -- resumo, no servidor.
  drop policy if exists imoveis_encaminhamentos_select on public.imoveis_encaminhamentos;
  create policy imoveis_encaminhamentos_select
    on public.imoveis_encaminhamentos
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  drop policy if exists imoveis_buscas_select on public.imoveis_buscas;
  create policy imoveis_buscas_select
    on public.imoveis_buscas
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  -- Importações: a imobiliária lê (a lista "Últimas importações" da tela).
  -- Ninguém grava pela sessão: quem grava é a rota de importação, no servidor.
  drop policy if exists imoveis_importacoes_select on public.imoveis_importacoes;
  create policy imoveis_importacoes_select
    on public.imoveis_importacoes
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  revoke all on table public.imoveis_detalhes from public, anon, authenticated, service_role;
  grant select, insert, update, delete on table public.imoveis_detalhes to authenticated;
  grant select, insert, update, delete on table public.imoveis_detalhes to service_role;

  revoke all on table public.imobiliario_configuracoes from public, anon, authenticated, service_role;
  grant select, insert, update on table public.imobiliario_configuracoes to authenticated;
  grant select, insert, update, delete on table public.imobiliario_configuracoes to service_role;

  revoke all on table public.imoveis_campos from public, anon, authenticated, service_role;
  grant select, insert, update, delete on table public.imoveis_campos to authenticated;
  grant select, insert, update, delete on table public.imoveis_campos to service_role;

  revoke all on table public.imoveis_valores from public, anon, authenticated, service_role;
  grant select, insert, update, delete on table public.imoveis_valores to authenticated;
  grant select, insert, update, delete on table public.imoveis_valores to service_role;

  revoke all on table public.imoveis_buscas from public, anon, authenticated, service_role;
  grant select on table public.imoveis_buscas to authenticated;
  grant select, insert, update, delete on table public.imoveis_buscas to service_role;

  revoke all on table public.imoveis_encaminhamentos from public, anon, authenticated, service_role;
  grant select on table public.imoveis_encaminhamentos to authenticated;
  grant select, insert, update, delete on table public.imoveis_encaminhamentos to service_role;

  revoke all on table public.imoveis_importacoes from public, anon, authenticated, service_role;
  grant select on table public.imoveis_importacoes to authenticated;
  grant select, insert, delete on table public.imoveis_importacoes to service_role;

  drop trigger if exists trg_imobiliario_conferir_vinculo on public.imoveis_detalhes;
  create trigger trg_imobiliario_conferir_vinculo
    before insert or update on public.imoveis_detalhes
    for each row execute function public.fn_imobiliario_conferir_vinculo();

  drop trigger if exists trg_imobiliario_conferir_campo on public.imoveis_campos;
  create trigger trg_imobiliario_conferir_campo
    before insert or update on public.imoveis_campos
    for each row execute function public.fn_imobiliario_conferir_campo();

  drop trigger if exists trg_imobiliario_conferir_valor on public.imoveis_valores;
  create trigger trg_imobiliario_conferir_valor
    before insert or update on public.imoveis_valores
    for each row execute function public.fn_imobiliario_conferir_valor();

  drop trigger if exists trg_imobiliario_conferir_busca on public.imoveis_buscas;
  create trigger trg_imobiliario_conferir_busca
    before insert or update on public.imoveis_buscas
    for each row execute function public.fn_imobiliario_conferir_busca();

  drop trigger if exists trg_imobiliario_conferir_encaminhamento on public.imoveis_encaminhamentos;
  create trigger trg_imobiliario_conferir_encaminhamento
    before insert or update on public.imoveis_encaminhamentos
    for each row execute function public.fn_imobiliario_conferir_encaminhamento();

  drop trigger if exists trg_imobiliario_conferir_configuracao on public.imobiliario_configuracoes;
  create trigger trg_imobiliario_conferir_configuracao
    before insert or update on public.imobiliario_configuracoes
    for each row execute function public.fn_imobiliario_conferir_configuracao();

  comment on table public.imoveis_detalhes is
    'Módulo imobiliário (opcional, ADR-0002, M01/M02): os campos de imóvel de um item de catalog_products, 1:1. Preço, código, descrição e fotos ficam no item. Leitura da imobiliária; cadastro de manager para cima ou do corretor liberado (fn_imobiliario_posso_cadastrar); apagar só manager.';
  comment on table public.imobiliario_configuracoes is
    'Módulo imobiliário (M02): a configuração de cada imobiliária. corretor_cadastra libera o corretor (agent) para cadastrar e editar imóveis; padrão desligado. canal_do_resumo_id (M06) é o número que envia o resumo ao corretor. repasse_ligado e prazo_do_ok_minutos (M07) ligam o repasse ao próximo corretor sem o "ok" no prazo; padrão desligado, 15 minutos. Quem muda é manager para cima.';
  comment on table public.imoveis_campos is
    'Módulo imobiliário (M03): os campos personalizados de imóvel de cada imobiliária (sim_nao, numero, lista, texto), com a ordem e "usar na busca" (nunca em texto). Leitura da imobiliária; escrita só de manager para cima. O tipo não muda depois de criado.';
  comment on table public.imoveis_valores is
    'Módulo imobiliário (M03): o valor de cada campo personalizado em cada imóvel, numa coluna por tipo. Gatilho fn_imobiliario_conferir_valor confere organização, tipo e opção da lista. Apagar o campo ou o imóvel apaga o valor.';
  comment on table public.imoveis_buscas is
    'Módulo imobiliário (M05): cada busca de imóveis feita pela Lia — o contato (e o negócio aberto dele, quando há um só), os critérios pedidos e os códigos oferecidos (fotografia, no máximo 3). Lida pelo resumo do corretor (M06) e pelo imóvel novo para leads antigos (M08). Leitura da imobiliária; só o servidor grava. Gatilho fn_imobiliario_conferir_busca recusa contato ou negócio de outra organização.';
  comment on table public.imoveis_encaminhamentos is
    'Módulo imobiliário (M06): cada cliente que a Lia qualificou e passou a um corretor — tipo (compra, aluguel ou captação), o que ela coletou, quem recebeu, por qual número e quando o resumo saiu. O envio do resumo espera o horário comercial (seg-sáb, 8h). M07: confirmado_em e repassado_em guardam o "ok" do corretor e o repasse. Leitura da imobiliária; só o servidor grava. Gatilho fn_imobiliario_conferir_encaminhamento recusa contato, negócio, conversa ou número de outra organização.';

  comment on table public.imoveis_importacoes is
    'Módulo imobiliário (M04): cada planilha de imóveis enviada — quando, quem (enviado_por_user_id), o arquivo e o resultado (total, criados, atualizados, com erro e as primeiras 100 linhas recusadas). Lida pela lista "Últimas importações" da tela de Imóveis. Leitura da imobiliária; só o servidor grava.';

  -- D5: RLS já ligada por nós; a rotina aplica as travas de suporte na mesma transação.
  perform public.fn_proteger_modulo_provisionado();
end;
$f$;

revoke execute on function public.fn_imobiliario_provisionar() from public, anon, authenticated;
grant execute on function public.fn_imobiliario_provisionar() to service_role;

comment on function public.fn_imobiliario_provisionar() is
  'Provisiona o schema do módulo imobiliário (ADR-0002 D2, M01/M02/M03/M04/M05/M06/M07): imoveis_detalhes, imobiliario_configuracoes, imoveis_campos, imoveis_valores, imoveis_buscas (M05), imoveis_encaminhamentos (M06) e imoveis_importacoes (M04), que nascem só na instalação do módulo. Sem parâmetro e com EXECUTE só de service_role (D4); termina em fn_proteger_modulo_provisionado() (D5).';

-- ── Quem já instalou recebe o registro das importações agora ─────────────────────────
do $reaplicar$
begin
  if to_regclass('public.imoveis_detalhes') is not null then
    perform public.fn_imobiliario_provisionar();
  end if;
end
$reaplicar$;
