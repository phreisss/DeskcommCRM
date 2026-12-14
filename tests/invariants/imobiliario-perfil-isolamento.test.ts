import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * M00 — o perfil imobiliário não vaza entre imobiliárias.
 *
 * Duas empresas recebem as linhas que `lib/imoveis/provisionar.ts` grava
 * (funil imobiliário e etapas, agente, teto de gasto, proteção de envio do
 * número e módulos desligados na empresa). O GESTOR (`manager`) da empresa A,
 * com o token simulado do jeito que o PostgREST o monta (`set role
 * authenticated` + `request.jwt.claims`), lê ZERO linhas da empresa B em cada
 * uma dessas tabelas — e lê as da própria empresa (controle positivo, para o
 * zero não ser um zero por qualquer outro motivo).
 *
 * O `test:db` fala `psql`, sem PostgREST, então o seed grava as linhas em SQL
 * com os mesmos valores de `lib/imoveis/perfil-imobiliario.ts`.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  ).trim();
}

const ORG_A = "1a1a1a1a-0000-4000-8000-0000000000a1";
const ORG_B = "1b1b1b1b-0000-4000-8000-0000000000b2";
const GESTOR_A = "1a1a1a1a-1111-4000-8000-0000000000a1";
const GESTOR_B = "1b1b1b1b-1111-4000-8000-0000000000b2";
const NUM_A = "1a1a1a1a-2222-4000-8000-0000000000a1";
const NUM_B = "1b1b1b1b-2222-4000-8000-0000000000b2";

function contarComo(usuario: string, consulta: string): number {
  const saida = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
    ${consulta}
  `);
  const ultima = saida.split("\n").at(-1);
  if (ultima === undefined || !/^\d+$/.test(ultima)) throw new Error(`saída inesperada do psql: ${saida}`);
  return Number(ultima);
}

function semearImobiliaria(org: string, gestor: string, numero: string, tag: string): string {
  // Sem PII real: e-mails e nomes sintéticos (LGPD).
  return `
    insert into auth.users (id, email) values ('${gestor}', 'imob-${tag}@invariant.test') on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'imob-inv-${tag}', 'Imobiliaria Invariante ${tag}', 'Imob ${tag}')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${gestor}', '${org}', 'manager', now()) on conflict do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${numero}', '${org}', 'imob-inv-${tag}', '\\x00'::bytea) on conflict (id) do nothing;

    do $seed$
    declare v_funil uuid;
    begin
      select id into v_funil from public.crm_pipelines where organization_id = '${org}' and slug = 'imobiliario';
      if v_funil is null then
        insert into public.crm_pipelines (organization_id, name, slug, is_default, position, vocabulary)
          values ('${org}', 'Imobiliário', 'imobiliario', false, 2000, '{"lead":"Cliente","won":"Fechado"}')
          returning id into v_funil;
        insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, agent_stage_hint, is_won, is_lost)
        select '${org}', v_funil, e.nome, e.slug, e.pos, e.passo, e.passo = 'won', e.passo = 'lost'
          from (values
            ('Novo', 'novo', 1000, 'new'),
            ('Em atendimento', 'em_atendimento', 2000, 'contacted'),
            ('Visita marcada', 'visita_marcada', 3000, 'qualifying'),
            ('Pós-visita', 'pos_visita', 4000, 'qualified'),
            ('Proposta', 'proposta', 5000, 'negotiating'),
            ('Fechado', 'fechado', 6000, 'won'),
            ('Perdido', 'perdido', 7000, 'lost')
          ) as e(nome, slug, pos, passo);
      end if;
    end
    $seed$;

    insert into public.ai_agents (organization_id, name, model, system_prompt, is_default)
      select '${org}', 'Lia', 'google/gemini-3.8-flash', 'Prompt sintético do invariante.', true
      where not exists (select 1 from public.ai_agents where organization_id = '${org}' and name = 'Lia');
    insert into public.ai_budgets (organization_id, monthly_limit_cents)
      values ('${org}', 50000) on conflict (organization_id) do update set monthly_limit_cents = 50000;
    insert into public.channel_knobs
        (channel_session_id, organization_id, window_start_hour, window_end_hour, prospeccao_dias, conversas_novas_por_hora)
      values ('${numero}', '${org}', 9, 20, '{1,2,3,4,5,6}', 30)
      on conflict (organization_id, channel_session_id) do nothing;
    insert into public.organization_modules (organization_id, modulo, estado)
      select '${org}', m, 'desligado' from unnest(array['setores','conferir_whatsapp','mcp_por_agente','cold_call']) m
      on conflict do nothing;
  `;
}

beforeAll(() => {
  sql(semearImobiliaria(ORG_A, GESTOR_A, NUM_A, "a") + semearImobiliaria(ORG_B, GESTOR_B, NUM_B, "b"));
});

const TABELAS = ["crm_pipelines", "crm_stages", "ai_agents", "ai_budgets", "channel_knobs"] as const;

describe("perfil imobiliário — isolamento entre imobiliárias", () => {
  // `organization_modules` não tem GRANT para `authenticated`: só o servidor
  // (service_role) lê. O token do gestor é recusado antes da RLS — de nenhuma
  // empresa, nem da própria.
  it("o token do gestor não lê organization_modules de empresa nenhuma", () => {
    expect(() => contarComo(GESTOR_A, `select count(*) from public.organization_modules;`)).toThrow(
      /permission denied for table organization_modules/,
    );
  });

  it.each(TABELAS)("o gestor da imobiliária A não lê nenhuma linha da B em %s", (tabela) => {
    expect(contarComo(GESTOR_A, `select count(*) from public.${tabela} where organization_id = '${ORG_B}';`)).toBe(0);
  });

  it.each(TABELAS)("o gestor da imobiliária A lê as linhas da própria empresa em %s (controle)", (tabela) => {
    expect(contarComo(GESTOR_A, `select count(*) from public.${tabela} where organization_id = '${ORG_A}';`)).toBeGreaterThan(0);
  });
});
