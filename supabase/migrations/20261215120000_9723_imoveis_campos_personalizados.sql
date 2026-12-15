-- manifest: **Campos personalizados de imóvel — ticket M03 de docs/imobiliario/tickets.md.** Redefine `fn_imobiliario_provisionar()` para criar também `imoveis_campos` (a definição de cada campo, por imobiliária: nome, tipo sim_nao/numero/lista/texto, opções da lista, "usar na busca" e posição) e `imoveis_valores` (o valor de cada campo em cada imóvel, numa coluna por tipo). Campos: leitura da imobiliária, escrita só de `manager` para cima. Valores: escrita de quem pode cadastrar imóvel (`fn_imobiliario_posso_cadastrar`). O gatilho `fn_imobiliario_conferir_valor` recusa valor de campo de outra organização, valor no tipo errado e opção que a lista não tem, inclusive na escrita do servidor; `fn_imobiliario_conferir_campo` mantém o tipo imutável e recusa tirar da lista uma opção em uso. Apagar o campo apaga os valores dele (FK em cascata). `fn_imobiliario_salvar` passa a gravar os valores recebidos em `p_detalhe.campos` na mesma transação do imóvel; sem a chave, os valores ficam como estão. `fn_imobiliario_ordenar_campos` (security invoker: a RLS de quem chama decide) grava a ordem. Reaplica a provisionadora onde o módulo já está instalado. Idempotente; espelho no apêndice do `baseline.sql`.

-- ---- imobiliário: campos personalizados (migration 9723, M03) ----

-- ─── Por que duas tabelas, e não `custom_fields jsonb` no imóvel ────────────
--
-- O ticket pede "usar na busca" (M05 filtra por campo) e "apagar o campo
-- remove o valor dele de todos os imóveis". Com tabela de valores, a busca é
-- um join tipado e o apagar é uma FK em cascata; com `jsonb` no imóvel, os
-- dois viram varredura e reescrita de toda linha (anti-pattern 6 do CLAUDE.md:
-- `jsonb` sem schema central).
--
-- Os campos-base (cidade, preço, quartos…) são COLUNAS de `imoveis_detalhes`
-- e `catalog_products`, e não linhas de `imoveis_campos`: não há o que apagar.

-- ── O gatilho dos valores ───────────────────────────────────────────────────
-- Não nomeia tabela que só existe com o módulo fora de SQL dinâmico de
-- plpgsql: compila sem o módulo instalado (D7).
create or replace function public.fn_imobiliario_conferir_valor()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  v_tipo text;
  v_opcoes text[];
begin
  select c.tipo, c.opcoes into v_tipo, v_opcoes
    from public.imoveis_campos c
   where c.id = new.campo_id and c.organization_id = new.organization_id;
  if not found then
    raise exception 'imovel_campo_de_outra_organizacao' using errcode = '23514';
  end if;
  if not exists (select 1 from public.imoveis_detalhes d
                  where d.product_id = new.product_id and d.organization_id = new.organization_id) then
    raise exception 'imovel_valor_de_outra_organizacao' using errcode = '23514';
  end if;

  if (v_tipo = 'sim_nao' and new.valor_bool is null)
     or (v_tipo = 'numero' and new.valor_numero is null)
     or (v_tipo in ('lista', 'texto') and new.valor_texto is null) then
    raise exception 'imovel_valor_no_tipo_errado' using errcode = '23514';
  end if;
  if v_tipo = 'lista' and not (new.valor_texto = any (v_opcoes)) then
    raise exception 'imovel_valor_fora_da_lista' using errcode = '23514';
  end if;
  return new;
end $f$;
revoke execute on function public.fn_imobiliario_conferir_valor() from public, anon, authenticated, service_role;

-- ── O gatilho dos campos ────────────────────────────────────────────────────
-- Na criação, o campo entra no fim da ordem. Depois, o tipo não muda (os
-- valores gravados são do tipo antigo) e a lista não perde opção em uso.
create or replace function public.fn_imobiliario_conferir_campo()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  if tg_op = 'INSERT' then
    if new.posicao is null then
      select coalesce(max(c.posicao), 0) + 1 into new.posicao
        from public.imoveis_campos c where c.organization_id = new.organization_id;
    end if;
    return new;
  end if;

  if row(new.organization_id, new.tipo) is distinct from row(old.organization_id, old.tipo) then
    raise exception 'imovel_campo_tipo_imutavel' using errcode = '23514';
  end if;
  if new.tipo = 'lista' and exists (
    select 1 from public.imoveis_valores v
     where v.campo_id = new.id and not (v.valor_texto = any (new.opcoes))
  ) then
    raise exception 'imovel_campo_opcao_em_uso' using errcode = '23514';
  end if;
  new.posicao := coalesce(new.posicao, old.posicao);
  return new;
end $f$;
revoke execute on function public.fn_imobiliario_conferir_campo() from public, anon, authenticated, service_role;

-- ── A provisionadora, agora com os campos personalizados ────────────────────
-- Mesmas três regras da D4 da 9718. Tudo idempotente: reinstalar não apaga
-- imóvel, configuração, campo nem valor.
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

  alter table public.imoveis_detalhes enable row level security;
  alter table public.imobiliario_configuracoes enable row level security;
  alter table public.imoveis_campos enable row level security;
  alter table public.imoveis_valores enable row level security;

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

  comment on table public.imoveis_detalhes is
    'Módulo imobiliário (opcional, ADR-0002, M01/M02): os campos de imóvel de um item de catalog_products, 1:1. Preço, código, descrição e fotos ficam no item. Leitura da imobiliária; cadastro de manager para cima ou do corretor liberado (fn_imobiliario_posso_cadastrar); apagar só manager.';
  comment on table public.imobiliario_configuracoes is
    'Módulo imobiliário (M02): a configuração de cada imobiliária. corretor_cadastra libera o corretor (agent) para cadastrar e editar imóveis; padrão desligado. Quem muda é manager para cima.';
  comment on table public.imoveis_campos is
    'Módulo imobiliário (M03): os campos personalizados de imóvel de cada imobiliária (sim_nao, numero, lista, texto), com a ordem e "usar na busca" (nunca em texto). Leitura da imobiliária; escrita só de manager para cima. O tipo não muda depois de criado.';
  comment on table public.imoveis_valores is
    'Módulo imobiliário (M03): o valor de cada campo personalizado em cada imóvel, numa coluna por tipo. Gatilho fn_imobiliario_conferir_valor confere organização, tipo e opção da lista. Apagar o campo ou o imóvel apaga o valor.';

  -- D5: RLS já ligada por nós; a rotina aplica as travas de suporte na mesma transação.
  perform public.fn_proteger_modulo_provisionado();
end;
$f$;

revoke execute on function public.fn_imobiliario_provisionar() from public, anon, authenticated;
grant execute on function public.fn_imobiliario_provisionar() to service_role;

comment on function public.fn_imobiliario_provisionar() is
  'Provisiona o schema do módulo imobiliário (ADR-0002 D2, M01/M02/M03): imoveis_detalhes, imobiliario_configuracoes, imoveis_campos e imoveis_valores, que nascem só na instalação do módulo. Sem parâmetro e com EXECUTE só de service_role (D4); termina em fn_proteger_modulo_provisionado() (D5).';

-- ── Gravar o imóvel: item + detalhe + valores na mesma transação ────────────
-- Igual à 9719, mais os valores: `p_detalhe.campos` é um objeto
-- `{ "<id do campo>": valor }`. Com a chave, os valores do imóvel passam a ser
-- exatamente os enviados (nulo ou texto em branco = sem valor); sem a chave,
-- ficam como estão.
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
  v_chave text;
  v_valor jsonb;
  v_tipo text;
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
  else
    -- Editar: só item que já é imóvel DESTA organização. Item de outra
    -- organização, ou que não é imóvel, não existe para esta porta.
    perform 1 from public.imoveis_detalhes d
     where d.organization_id = p_org and d.product_id = p_id
     for update;
    if not found then
      raise exception 'imovel_nao_encontrado' using errcode = 'P0002';
    end if;
    v_id := p_id;

    update public.catalog_products p set
      codigo = coalesce(v_codigo, p.codigo),
      nome = nullif(btrim(coalesce(p_item->>'nome', '')), ''),
      descricao = nullif(btrim(coalesce(p_item->>'descricao', '')), ''),
      preco_cents = (p_item->>'preco_cents')::bigint,
      controla_estoque = false,
      ativo = v_status = 'disponivel',
      updated_at = now()
     where p.organization_id = p_org and p.id = v_id;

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
     where d.organization_id = p_org and d.product_id = v_id;
  end if;

  -- Os valores dos campos personalizados (M03).
  if p_detalhe ? 'campos' and to_regclass('public.imoveis_valores') is not null then
    if jsonb_typeof(p_detalhe->'campos') <> 'object' then
      raise exception 'imovel_campos_invalidos' using errcode = '22023';
    end if;
    delete from public.imoveis_valores v where v.organization_id = p_org and v.product_id = v_id;
    for v_chave, v_valor in select e.key, e.value from jsonb_each(p_detalhe->'campos') e loop
      -- O campo é DESTA organização? Chave que nem é uuid cai aqui também.
      select c.tipo into v_tipo from public.imoveis_campos c
       where c.organization_id = p_org and c.id::text = lower(v_chave);
      if not found then
        raise exception 'imovel_campo_nao_encontrado' using errcode = '22023';
      end if;
      continue when jsonb_typeof(v_valor) = 'null'
        or (jsonb_typeof(v_valor) = 'string' and btrim(v_valor #>> '{}') = '');
      insert into public.imoveis_valores (
        product_id, campo_id, organization_id, valor_bool, valor_numero, valor_texto
      ) values (
        v_id, lower(v_chave)::uuid, p_org,
        case when v_tipo = 'sim_nao' then (v_valor #>> '{}')::boolean end,
        case when v_tipo = 'numero' then (v_valor #>> '{}')::numeric end,
        case when v_tipo in ('lista', 'texto') then btrim(v_valor #>> '{}') end
      );
    end loop;
  end if;

  return v_id;
end $f$;
revoke execute on function public.fn_imobiliario_salvar(uuid, uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.fn_imobiliario_salvar(uuid, uuid, uuid, jsonb, jsonb) to service_role;
comment on function public.fn_imobiliario_salvar(uuid, uuid, uuid, jsonb, jsonb) is
  'Módulo imobiliário (M02/M03): grava o item de catalog_products, o detalhe de imóvel e os valores dos campos personalizados (p_detalhe.campos) na mesma transação, com controla_estoque=false e ativo = (status = disponivel). Confere a permissão do ator no banco (fn_imobiliario_pode_cadastrar). Só service_role.';

-- ── A ordem dos campos ──────────────────────────────────────────────────────
-- SECURITY INVOKER: quem decide é a RLS de quem chama — o corretor (ou o
-- gestor de outra imobiliária) não atualiza nenhuma linha, e a função devolve 0.
create or replace function public.fn_imobiliario_ordenar_campos(p_org uuid, p_ids uuid[])
returns integer
language plpgsql
security invoker
set search_path = public, pg_temp
as $f$
declare
  v_n integer;
begin
  update public.imoveis_campos c set posicao = o.ord, updated_at = now()
    from unnest(p_ids) with ordinality as o(id, ord)
   where c.organization_id = p_org and c.id = o.id;
  get diagnostics v_n = row_count;
  return v_n;
end $f$;
revoke execute on function public.fn_imobiliario_ordenar_campos(uuid, uuid[]) from public, anon;
grant execute on function public.fn_imobiliario_ordenar_campos(uuid, uuid[]) to authenticated, service_role;
comment on function public.fn_imobiliario_ordenar_campos(uuid, uuid[]) is
  'Módulo imobiliário (M03): grava a ordem dos campos personalizados (posição = lugar na lista). SECURITY INVOKER — a RLS de imoveis_campos (manager para cima) decide; devolve quantas linhas mudou.';

-- ── Quem já instalou recebe as tabelas novas agora ──────────────────────────
do $reaplicar$
begin
  if to_regclass('public.imoveis_detalhes') is not null then
    perform public.fn_imobiliario_provisionar();
  end if;
end
$reaplicar$;
