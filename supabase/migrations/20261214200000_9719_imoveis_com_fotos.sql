-- manifest: **Imóveis com fotos — ticket M02 de docs/imobiliario/tickets.md.** Redefine `fn_imobiliario_provisionar()` para criar também `imobiliario_configuracoes` (uma linha por imobiliária; hoje só "corretor pode cadastrar imóveis", desligado por padrão, e quem muda é `manager` para cima). A escrita de `imoveis_detalhes` pela sessão passa a seguir `fn_imobiliario_posso_cadastrar(org)`: manager/admin, ou agent com a permissão ligada; apagar continua de manager. `fn_imobiliario_salvar(ator, org, id, item, detalhe)` grava o item de `catalog_products` e o detalhe JUNTOS, com `controla_estoque = false` e `ativo` = status `disponivel` (a busca do agente filtra `ativo`); `fn_imobiliario_mudar_status` troca o status e o `ativo` na mesma transação. As duas conferem a permissão do ATOR no banco e só o `service_role` executa. Reaplica a provisionadora onde o módulo já está instalado. Idempotente; espelho no apêndice do `baseline.sql`.

-- ---- imobiliário: imóveis com fotos, permissão do corretor e gravação conjunta (migration 9719, M02) ----

-- ─── Por que uma função de gravação, e não o PostgREST ──────────────────────
--
-- O imóvel é DUAS linhas: o item de `catalog_products` (nome, descrição,
-- `preco_cents`, `fotos`, `ativo`) e o detalhe em `imoveis_detalhes`. Gravar
-- as duas pela sessão daria um imóvel pela metade quando a segunda falha, e a
-- escrita de `catalog_products` é de `manager` (núcleo) — o corretor com a
-- permissão ligada não passaria. A função grava as duas na mesma transação e
-- confere a permissão do ATOR no banco: esconder o botão é cortesia, quem
-- recusa é aqui.
--
-- Ela só escreve em item que JÁ é imóvel (tem detalhe): o corretor liberado
-- não alcança a camiseta do catálogo pela porta do imóvel.
--
-- ─── O status decide o que o agente oferece ─────────────────────────────────
--
-- `crm_search_products` (lib/mcp/tools/comercio.ts) só devolve `ativo = true`.
-- Decisão do dono do produto (14/12/2026): só `disponivel` é oferecido;
-- reservado, vendido, alugado e inativo saem da busca. `controla_estoque` é
-- sempre `false` — senão o filtro de estoque esconderia todo imóvel (risco
-- listado nos tickets).

-- ── A permissão, perguntada pelo servidor (ator explícito) ──────────────────
-- plpgsql e `to_regclass` primeiro: compila sem o módulo instalado (D7).
create or replace function public.fn_imobiliario_pode_cadastrar(p_ator uuid, p_org uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $f$
declare
  v_papel text;
  v_liberado boolean := false;
begin
  if p_ator is null or p_org is null or to_regclass('public.imobiliario_configuracoes') is null then
    return false;
  end if;
  select uo.role into v_papel from public.user_organizations uo
   where uo.user_id = p_ator and uo.organization_id = p_org and uo.revoked_at is null;
  if v_papel in ('manager', 'admin') then
    return true;
  end if;
  if v_papel = 'agent' then
    select c.corretor_cadastra into v_liberado from public.imobiliario_configuracoes c
     where c.organization_id = p_org;
    return coalesce(v_liberado, false);
  end if;
  return false;
end $f$;
revoke execute on function public.fn_imobiliario_pode_cadastrar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_imobiliario_pode_cadastrar(uuid, uuid) to service_role;

-- ── A mesma pergunta, pela sessão (RLS e tela) ──────────────────────────────
-- Só sobre QUEM PERGUNTA: um `authenticated` não sonda a permissão de outra pessoa.
create or replace function public.fn_imobiliario_posso_cadastrar(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $f$
  select public.fn_imobiliario_pode_cadastrar(auth.uid(), p_org);
$f$;
revoke execute on function public.fn_imobiliario_posso_cadastrar(uuid) from public, anon;
grant execute on function public.fn_imobiliario_posso_cadastrar(uuid) to authenticated, service_role;

-- ── A provisionadora, agora com a configuração do módulo ────────────────────
-- Mesmas três regras da D4 da 9718. Tudo idempotente: reinstalar não apaga
-- imóvel nem configuração.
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

  alter table public.imoveis_detalhes enable row level security;
  alter table public.imobiliario_configuracoes enable row level security;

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

  revoke all on table public.imoveis_detalhes from public, anon, authenticated, service_role;
  grant select, insert, update, delete on table public.imoveis_detalhes to authenticated;
  grant select, insert, update, delete on table public.imoveis_detalhes to service_role;

  revoke all on table public.imobiliario_configuracoes from public, anon, authenticated, service_role;
  grant select, insert, update on table public.imobiliario_configuracoes to authenticated;
  grant select, insert, update, delete on table public.imobiliario_configuracoes to service_role;

  drop trigger if exists trg_imobiliario_conferir_vinculo on public.imoveis_detalhes;
  create trigger trg_imobiliario_conferir_vinculo
    before insert or update on public.imoveis_detalhes
    for each row execute function public.fn_imobiliario_conferir_vinculo();

  comment on table public.imoveis_detalhes is
    'Módulo imobiliário (opcional, ADR-0002, M01/M02): os campos de imóvel de um item de catalog_products, 1:1. Preço, código, descrição e fotos ficam no item. Leitura da imobiliária; cadastro de manager para cima ou do corretor liberado (fn_imobiliario_posso_cadastrar); apagar só manager.';
  comment on table public.imobiliario_configuracoes is
    'Módulo imobiliário (M02): a configuração de cada imobiliária. corretor_cadastra libera o corretor (agent) para cadastrar e editar imóveis; padrão desligado. Quem muda é manager para cima.';

  -- D5: RLS já ligada por nós; a rotina aplica as travas de suporte na mesma transação.
  perform public.fn_proteger_modulo_provisionado();
end;
$f$;

revoke execute on function public.fn_imobiliario_provisionar() from public, anon, authenticated;
grant execute on function public.fn_imobiliario_provisionar() to service_role;

comment on function public.fn_imobiliario_provisionar() is
  'Provisiona o schema do módulo imobiliário (ADR-0002 D2, M01/M02): imoveis_detalhes e imobiliario_configuracoes, que nascem só na instalação do módulo. Sem parâmetro e com EXECUTE só de service_role (D4); termina em fn_proteger_modulo_provisionado() (D5).';

-- ── Gravar o imóvel: item + detalhe na mesma transação ──────────────────────
-- `p_id` nulo = cadastrar; preenchido = editar um item que JÁ é imóvel desta
-- organização. Campo obrigatório ausente cai no NOT NULL (23502) ou no CHECK
-- (23514) — a rota traduz para a mensagem da tela.
create or replace function public.fn_imobiliario_salvar(
  p_ator uuid, p_org uuid, p_id uuid, p_item jsonb, p_detalhe jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  v_id uuid;
  v_status text := coalesce(nullif(p_detalhe->>'status', ''), 'disponivel');
  v_codigo text := nullif(btrim(coalesce(p_item->>'codigo', '')), '');
begin
  if to_regclass('public.imoveis_detalhes') is null then
    raise exception 'imobiliario_nao_instalado' using errcode = 'P0002';
  end if;
  if not public.fn_imobiliario_pode_cadastrar(p_ator, p_org) then
    raise exception 'imobiliario_sem_permissao' using errcode = '42501';
  end if;

  if p_id is null then
    insert into public.catalog_products (
      organization_id, codigo, nome, descricao, preco_cents, moeda,
      controla_estoque, quantidade, ativo, origem
    ) values (
      p_org,
      coalesce(v_codigo, 'IMV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
      nullif(btrim(coalesce(p_item->>'nome', '')), ''),
      nullif(btrim(coalesce(p_item->>'descricao', '')), ''),
      (p_item->>'preco_cents')::bigint,
      coalesce(nullif(p_item->>'moeda', ''), 'BRL'),
      false, 0, v_status = 'disponivel', 'manual'
    )
    returning id into v_id;

    insert into public.imoveis_detalhes (
      product_id, organization_id, finalidade, tipo, cidade, bairro, condominio_cents,
      quartos, suites, vagas, area_m2, link, status
    ) values (
      v_id, p_org,
      nullif(p_detalhe->>'finalidade', ''),
      nullif(p_detalhe->>'tipo', ''),
      p_detalhe->>'cidade',
      nullif(btrim(coalesce(p_detalhe->>'bairro', '')), ''),
      (p_detalhe->>'condominio_cents')::bigint,
      (p_detalhe->>'quartos')::smallint,
      (p_detalhe->>'suites')::smallint,
      (p_detalhe->>'vagas')::smallint,
      (p_detalhe->>'area_m2')::numeric,
      nullif(btrim(coalesce(p_detalhe->>'link', '')), ''),
      v_status
    );
    return v_id;
  end if;

  -- Editar: só item que já é imóvel DESTA organização. Item de outra
  -- organização, ou que não é imóvel, não existe para esta porta.
  perform 1 from public.imoveis_detalhes d
   where d.organization_id = p_org and d.product_id = p_id
   for update;
  if not found then
    raise exception 'imovel_nao_encontrado' using errcode = 'P0002';
  end if;

  update public.catalog_products p set
    codigo = coalesce(v_codigo, p.codigo),
    nome = nullif(btrim(coalesce(p_item->>'nome', '')), ''),
    descricao = nullif(btrim(coalesce(p_item->>'descricao', '')), ''),
    preco_cents = (p_item->>'preco_cents')::bigint,
    controla_estoque = false,
    ativo = v_status = 'disponivel',
    updated_at = now()
   where p.organization_id = p_org and p.id = p_id;

  update public.imoveis_detalhes d set
    finalidade = nullif(p_detalhe->>'finalidade', ''),
    tipo = nullif(p_detalhe->>'tipo', ''),
    cidade = p_detalhe->>'cidade',
    bairro = nullif(btrim(coalesce(p_detalhe->>'bairro', '')), ''),
    condominio_cents = (p_detalhe->>'condominio_cents')::bigint,
    quartos = (p_detalhe->>'quartos')::smallint,
    suites = (p_detalhe->>'suites')::smallint,
    vagas = (p_detalhe->>'vagas')::smallint,
    area_m2 = (p_detalhe->>'area_m2')::numeric,
    link = nullif(btrim(coalesce(p_detalhe->>'link', '')), ''),
    status = v_status,
    updated_at = now()
   where d.organization_id = p_org and d.product_id = p_id;
  return p_id;
end $f$;
revoke execute on function public.fn_imobiliario_salvar(uuid, uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.fn_imobiliario_salvar(uuid, uuid, uuid, jsonb, jsonb) to service_role;
comment on function public.fn_imobiliario_salvar(uuid, uuid, uuid, jsonb, jsonb) is
  'Módulo imobiliário (M02): grava o item de catalog_products e o detalhe de imóvel na mesma transação, com controla_estoque=false e ativo = (status = disponivel). Confere a permissão do ator no banco (fn_imobiliario_pode_cadastrar). Só service_role.';

-- ── Mudar o status: detalhe e `ativo` juntos ────────────────────────────────
create or replace function public.fn_imobiliario_mudar_status(
  p_ator uuid, p_org uuid, p_id uuid, p_status text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  if to_regclass('public.imoveis_detalhes') is null then
    raise exception 'imobiliario_nao_instalado' using errcode = 'P0002';
  end if;
  if not public.fn_imobiliario_pode_cadastrar(p_ator, p_org) then
    raise exception 'imobiliario_sem_permissao' using errcode = '42501';
  end if;
  update public.imoveis_detalhes d set status = p_status, updated_at = now()
   where d.organization_id = p_org and d.product_id = p_id;
  if not found then
    raise exception 'imovel_nao_encontrado' using errcode = 'P0002';
  end if;
  update public.catalog_products p set ativo = p_status = 'disponivel', updated_at = now()
   where p.organization_id = p_org and p.id = p_id;
end $f$;
revoke execute on function public.fn_imobiliario_mudar_status(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_imobiliario_mudar_status(uuid, uuid, uuid, text) to service_role;
comment on function public.fn_imobiliario_mudar_status(uuid, uuid, uuid, text) is
  'Módulo imobiliário (M02): troca o status do imóvel e o ativo do item na mesma transação (só disponivel aparece na busca do agente). Confere a permissão do ator. Só service_role.';

-- ── Quem já instalou recebe a tabela nova e as policies novas agora ─────────
do $reaplicar$
begin
  if to_regclass('public.imoveis_detalhes') is not null then
    perform public.fn_imobiliario_provisionar();
  end if;
end
$reaplicar$;
