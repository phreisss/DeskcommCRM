-- manifest: **Módulo imobiliário como módulo provisionado (ADR-0002 D2/D3/D4/D5) — ticket M01 de docs/imobiliario/tickets.md.** Cria `public.fn_imobiliario_provisionar()`, sem parâmetro e com EXECUTE só de `service_role`, que cria `imoveis_detalhes` (1:1 com um item de `catalog_products`: o preço, o código e a descrição ficam no item; aqui ficam finalidade, tipo, cidade, bairro, condomínio em centavos, quartos, suítes, vagas, área, link e status). Leitura para quem é da imobiliária; escrita de `manager` para cima, por policy por operação. Um gatilho recusa item de outra organização e congela o vínculo. Quem não instala o módulo não carrega a tabela. Idempotente; espelho no apêndice do `baseline.sql`.

-- ---- imobiliário: o detalhe de imóvel vira módulo provisionado (migration 9718, M01) ----

-- ─── O que esta tabela é ────────────────────────────────────────────────────
--
-- O imóvel é um item do catálogo (`catalog_products`): código, nome, descrição,
-- `preco_cents`, foto e `ativo` são dele, e é por isso que o agente, as
-- campanhas e as fotos do catálogo já funcionam com imóveis. Esta tabela guarda
-- só o que é de imóvel, numa linha por item — o mesmo desenho de
-- `catalog_service_details` (doc 212). Dinheiro em `_cents`; a moeda é a do item.
--
-- ─── Quem escreve ───────────────────────────────────────────────────────────
--
-- Leitura: todo membro da imobiliária (o corretor precisa ver o imóvel para
-- atender). Escrita: `manager` para cima, por policy POR OPERAÇÃO — uma policy
-- `for all` com USING = membro deixaria o `agent` apagar (a lição de 0480,
-- `honorarios-rls-por-operacao`). O ticket M02 decide se o corretor também
-- cadastra; a mudança é nesta policy, com teste.
--
-- ─── Corte de 30/10/2026 ────────────────────────────────────────────────────
--
-- Tabela nova em `public` não recebe mais privilégio implícito: os `grant`
-- dentro da provisionadora são explícitos.

-- ── O gatilho de vínculo ────────────────────────────────────────────────────
-- Molde: `fn_catalogo_servicos_conferir_vinculos`. Uma FK simples para
-- `catalog_products(id)` aceitaria item de OUTRA organização; o gatilho confere
-- a organização, inclusive na escrita do servidor. Depois de criado, o vínculo
-- não muda: mudar de item ou de organização é apagar e criar de novo.
-- Não nomeia `imoveis_detalhes`, então compila sem a tabela (D7).
create or replace function public.fn_imobiliario_conferir_vinculo()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  if tg_op = 'UPDATE' then
    if row(new.organization_id, new.product_id)
       is distinct from row(old.organization_id, old.product_id) then
      raise exception 'imobiliario_vinculo_imutavel' using errcode = '23514';
    end if;
    return new;
  end if;
  if not exists (select 1 from public.catalog_products
                  where organization_id = new.organization_id and id = new.product_id) then
    raise exception 'imobiliario_vinculo_invalido' using errcode = '23503';
  end if;
  return new;
end $f$;
revoke execute on function public.fn_imobiliario_conferir_vinculo() from public, anon, authenticated, service_role;

-- ── A FUNÇÃO ────────────────────────────────────────────────────────────────
-- Três regras da D4: sem parâmetro; security definer com EXECUTE só de
-- service_role nas DUAS origens de grant; o corpo não escreve fora do módulo.
-- Os CHECKs nunca resultam em NULL: coluna opcional entra como `is null or …`.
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

  alter table public.imoveis_detalhes enable row level security;

  drop policy if exists imoveis_detalhes_select on public.imoveis_detalhes;
  create policy imoveis_detalhes_select
    on public.imoveis_detalhes
    for select using (
      public.fn_is_platform_admin()
      or organization_id in (select public.fn_user_org_ids())
    );

  drop policy if exists imoveis_detalhes_insert on public.imoveis_detalhes;
  create policy imoveis_detalhes_insert
    on public.imoveis_detalhes
    for insert with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  drop policy if exists imoveis_detalhes_update on public.imoveis_detalhes;
  create policy imoveis_detalhes_update
    on public.imoveis_detalhes
    for update using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    ) with check (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  drop policy if exists imoveis_detalhes_delete on public.imoveis_detalhes;
  create policy imoveis_detalhes_delete
    on public.imoveis_detalhes
    for delete using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    );

  revoke all on table public.imoveis_detalhes from public, anon, authenticated, service_role;
  grant select, insert, update, delete on table public.imoveis_detalhes to authenticated;
  grant select, insert, update, delete on table public.imoveis_detalhes to service_role;

  drop trigger if exists trg_imobiliario_conferir_vinculo on public.imoveis_detalhes;
  create trigger trg_imobiliario_conferir_vinculo
    before insert or update on public.imoveis_detalhes
    for each row execute function public.fn_imobiliario_conferir_vinculo();

  comment on table public.imoveis_detalhes is
    'Módulo imobiliário (opcional, ADR-0002, M01): os campos de imóvel de um item de catalog_products, 1:1. Preço, código, descrição e foto ficam no item. Leitura da imobiliária; escrita de manager para cima.';

  -- D5: RLS já ligada por nós; a rotina aplica as travas de suporte na mesma transação.
  perform public.fn_proteger_modulo_provisionado();
end;
$f$;

revoke execute on function public.fn_imobiliario_provisionar() from public, anon, authenticated;
grant execute on function public.fn_imobiliario_provisionar() to service_role;

comment on function public.fn_imobiliario_provisionar() is
  'Provisiona o schema do módulo imobiliário (ADR-0002 D2, M01): a tabela imoveis_detalhes, que nasce só na instalação do módulo. Sem parâmetro e com EXECUTE só de service_role (D4); termina em fn_proteger_modulo_provisionado() para a tabela nascer protegida na mesma transação (D5).';
