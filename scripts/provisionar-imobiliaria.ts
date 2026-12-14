/**
 * Aplica o PERFIL IMOBILIÁRIO a uma empresa que já existe (ticket M00).
 *
 * Idempotente: rodar de novo não duplica funil, etapas nem agente — só aplica o
 * que falta. Rode de novo depois de conectar um número, para ele receber a
 * proteção de envio.
 *
 * Uso (no servidor, dentro do contêiner do app; localmente com o .env.local):
 *   pnpm tsx --env-file=.env.local scripts/provisionar-imobiliaria.ts \
 *     --empresa <organization_id> --teto-mensal-reais 300 \
 *     [--modelo google/gemini-3.8-flash] [--nome-do-agente Lia]
 *
 * O que ele NÃO faz: ligar e desligar recursos do SERVIDOR (é em /admin/sistema
 * e /admin/modulos, pelo dono) nem cadastrar a chave do Google (Agente de IA ›
 * Provedores). A referência do servidor está em `lib/imoveis/perfil-imobiliario.ts`.
 */
import { parseArgs } from "node:util";

import { z } from "zod";

import { audit } from "@/lib/audit";
import { provisionarImobiliaria } from "@/lib/imoveis/provisionar-no-banco";
import { createAdminClient } from "@/lib/supabase/admin";

const MODELO_PADRAO = "google/gemini-3.8-flash";

const argumentos = z.object({
  empresa: z.string().uuid("--empresa precisa ser o id (uuid) da empresa"),
  tetoMensalReais: z.coerce.number().positive("--teto-mensal-reais precisa ser maior que zero"),
  modelo: z.string().regex(/^[a-z0-9-]+\/[\w.:-]+$/, "--modelo no formato provedor/modelo").default(MODELO_PADRAO),
  nomeDoAgente: z.string().trim().min(1).max(60).optional(),
});

function escrever(texto: string): void {
  process.stdout.write(`${texto}\n`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      empresa: { type: "string" },
      "teto-mensal-reais": { type: "string" },
      modelo: { type: "string" },
      "nome-do-agente": { type: "string" },
    },
  });
  const lido = argumentos.safeParse({
    empresa: values.empresa,
    tetoMensalReais: values["teto-mensal-reais"],
    modelo: values.modelo,
    nomeDoAgente: values["nome-do-agente"],
  });
  if (!lido.success) {
    process.stderr.write(`${lido.error.issues.map((i) => i.message).join("\n")}\n`);
    process.exit(2);
  }
  const { empresa, tetoMensalReais, modelo, nomeDoAgente } = lido.data;

  const resultado = await provisionarImobiliaria(createAdminClient(), empresa, {
    modelo,
    tetoMensalCents: Math.round(tetoMensalReais * 100),
    nomeDoAgente,
  });

  if (resultado.acoes.length === 0) {
    escrever("Nada a fazer: a empresa já está no perfil imobiliário.");
    return;
  }
  await audit({
    action: "imobiliario.perfil_provisionado",
    organizationId: empresa,
    resourceType: "organization",
    resourceId: empresa,
    bypassedRls: true,
    actingAsPlatformAdmin: true,
    metadata: { acoes: resultado.acoes.map((a) => a.tipo), modelo },
  });
  escrever(`Perfil imobiliário aplicado (${resultado.acoes.length} ações):`);
  for (const a of resultado.acoes) escrever(`  - ${a.tipo}`);
  for (const aviso of resultado.avisos) escrever(`Atenção: ${aviso}`);
}

main().catch((erro: unknown) => {
  process.stderr.write(`${erro instanceof Error ? erro.message : String(erro)}\n`);
  process.exit(1);
});
