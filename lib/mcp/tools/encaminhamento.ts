/**
 * O ENCAMINHAMENTO AO CORRETOR — `crm_encaminhar_ao_corretor` (ticket M06 de
 * docs/imobiliario/tickets.md).
 *
 * A Lia qualificou o cliente (ou coletou o imóvel do proprietário que quer
 * anunciar) e passa a conversa a um corretor. Esta ferramenta:
 *
 *   1. passa a conversa para humano pela MESMA ferramenta de sempre
 *      (`crm_request_human_handoff`): é ela que cala a Lia, avisa a fila e
 *      escolhe o corretor — rodízio entre os elegíveis do número, ou a pessoa
 *      fixa que a regra do número aponta. Nenhum segundo rodízio nasce aqui;
 *   2. grava o encaminhamento em `imoveis_encaminhamentos` (o que a Lia
 *      coletou, quem recebeu, quando o resumo pode sair);
 *   3. deixa a linha no histórico do negócio e no log de auditoria;
 *   4. põe na fila o envio do resumo ao corretor (`imobiliario.resumo_ao_corretor`),
 *      que espera o horário comercial e o corretor (`lib/imoveis/resumo-ao-corretor.ts`).
 *
 * A organização vem de `ctx.organizationId` e o contato de `ctx.contatoDoTurno`,
 * nunca do input: service role passa por cima da RLS, então TODA consulta filtra
 * `organization_id` à mão.
 */
import { z } from "zod";

import { FINALIDADES, TIPOS_DE_IMOVEL } from "@/lib/imoveis/cadastro";
import { quandoEnviarResumo, type TipoDeEncaminhamento } from "@/lib/imoveis/encaminhamento";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";

import type { McpContext, McpToolDefinition } from "../types";
import { crmRequestHumanHandoff } from "./handoff";

const DESLIGADO = { error: "O módulo imobiliário está desligado nesta instalação." } as const;

/** O evento que o envio do resumo consome (`lib/imoveis/resumo-ao-corretor.ts`). */
export const EVENTO_RESUMO_AO_CORRETOR = "imobiliario.resumo_ao_corretor";
export const ACAO_LEAD_ENCAMINHADO = "imobiliario.lead_encaminhado";
export const ATIVIDADE_ENCAMINHADO = "imovel_encaminhado";

const texto = (max: number) => z.string().trim().min(1).max(max);

const inputShape = {
  tipo: z.enum(["compra", "aluguel", "captacao"]).describe("captacao = proprietário que quer anunciar o imóvel dele."),
  nome: texto(120).describe("Nome do cliente, como ele se apresentou."),
  prazo: texto(200).optional().describe("Quando ele quer comprar ou se mudar."),
  financiamento: texto(200).optional().describe("Se vai financiar e em que pé está."),
  visita: texto(200).optional().describe("Quando prefere visitar ou ser chamado."),
  captacao: z
    .object({
      endereco: texto(300),
      tipo: z.enum(TIPOS_DE_IMOVEL),
      finalidade: z.enum(FINALIDADES),
      valor_cents: z.number().int().min(0).describe("Em centavos: 500 mil = 50000000."),
    })
    .optional()
    .describe("Só na captação: o imóvel do proprietário."),
};

type Entrada = {
  tipo: TipoDeEncaminhamento;
  nome: string;
  prazo?: string;
  financiamento?: string;
  visita?: string;
  captacao?: { endereco: string; tipo: string; finalidade: string; valor_cents: number };
};

const ORIENTACAO =
  "Diga ao cliente que um corretor da imobiliária vai falar com ele, sem prometer horário. A partir daqui " +
  "você não responde mais esta conversa: quem segue é o corretor.";

interface Conversa {
  id: string;
  contact_id: string;
  channel_session_id: string;
}

/** A conversa do contato do turno com a imobiliária: a mais recente que ainda não terminou. */
async function conversaDoTurno(ctx: McpContext, contato: string): Promise<Conversa | null> {
  const { data, error } = await ctx.supabase
    .from("conversations")
    .select("id, contact_id, channel_session_id")
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contato)
    .in("status", ["open", "pending", "ai_handling", "claimed"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`encaminhar_falhou: ${error.message}`);
  return (data as Conversa | null) ?? null;
}

/** O negócio aberto do contato, quando há um só sem ambiguidade (mesma regra do resto do motor). */
async function negocioDoContato(ctx: McpContext, contato: string): Promise<string | null> {
  const { data, error } = await ctx.supabase
    .from("crm_leads")
    .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contato)
    .eq("status", "open")
    .limit(20);
  if (error) return null;
  const r = resolveActiveLeadForContact((data ?? []) as LeadCandidate[]);
  return r.routed ? r.leadId : null;
}

async function fusoDaOrganizacao(ctx: McpContext): Promise<string | null> {
  const { data } = await ctx.supabase.from("organizations").select("timezone").eq("id", ctx.organizationId).maybeSingle();
  return (data as { timezone: string | null } | null)?.timezone ?? null;
}

/** O que a Lia coletou, sem as chaves que não vieram (`undefined` não vai para o `jsonb`). */
function dadosColetados(e: Entrada): Record<string, unknown> {
  const { tipo: _tipo, ...resto } = e;
  return Object.fromEntries(Object.entries(resto).filter(([, v]) => v !== undefined));
}

export const crmEncaminharAoCorretor: McpToolDefinition<typeof inputShape> = {
  name: "crm_encaminhar_ao_corretor",
  description:
    "Passa o cliente qualificado a um corretor da imobiliária, que recebe um resumo no WhatsApp. Use quando " +
    "já souber o nome e o que ele quer (comprar, alugar, ou anunciar o imóvel dele = captacao). Preencha só o " +
    "que ele disse. Depois disso você para de responder esta conversa. Siga a `orientacao` da resposta.",
  inputSchema: inputShape,
  category: "handoff",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!(await moduloLigado(ctx.supabase, "imobiliario", ctx.organizationId))) return DESLIGADO;
    const entrada = input as Entrada;
    if (entrada.tipo === "captacao" && !entrada.captacao) {
      return { error: "Na captação, informe o imóvel do proprietário (endereço, tipo, finalidade e valor)." };
    }
    const contato = ctx.contatoDoTurno;
    if (!contato) return { error: "Encaminhar ao corretor só funciona dentro de uma conversa com o cliente." };
    const conversa = await conversaDoTurno(ctx, contato);
    if (!conversa) return { error: "Não achei uma conversa aberta com este cliente." };

    // 1. A passagem para humano de sempre: cala a Lia e escolhe o corretor.
    const passagem = (await crmRequestHumanHandoff.handler(
      {
        conversation_id: conversa.id,
        reason: "Cliente qualificado pela Lia e encaminhado ao corretor (módulo imobiliário).",
        urgency: "normal",
        cliente_quer: entrada.tipo === "captacao" ? "anunciar o imóvel dele" : `${entrada.tipo} de imóvel`,
      },
      ctx,
    )) as { assigned_to: string | null; queued: boolean };

    // 2. O encaminhamento, com quando o resumo pode sair.
    const lead = await negocioDoContato(ctx, contato);
    const enviarEm = quandoEnviarResumo(new Date(), await fusoDaOrganizacao(ctx));
    const { data: linha, error } = await ctx.supabase
      .from("imoveis_encaminhamentos")
      .insert({
        organization_id: ctx.organizationId,
        contact_id: contato,
        lead_id: lead,
        conversation_id: conversa.id,
        tipo: entrada.tipo,
        dados: dadosColetados(entrada),
        corretor_user_id: passagem.assigned_to,
        enviar_em: enviarEm.toISOString(),
      })
      .select("id")
      .single();
    if (error || !linha) throw new Error(`encaminhar_falhou: ${error?.message ?? "sem linha"}`);
    const encaminhamento = (linha as { id: string }).id;

    // 3. Histórico do negócio e auditoria (nenhum dos dois derruba o encaminhamento).
    if (lead) {
      const r = await emitLeadActivity(ctx.supabase, {
        organizationId: ctx.organizationId,
        leadId: lead,
        contactId: contato,
        type: ATIVIDADE_ENCAMINHADO,
        sourceModule: "imobiliario",
        sourceId: encaminhamento,
        actor: ctx.actor,
        reason: entrada.tipo === "captacao" ? "Captação encaminhada ao corretor" : "Cliente encaminhado ao corretor",
        payload: { tipo: entrada.tipo, corretor_user_id: passagem.assigned_to },
      });
      if (!r.ok) logger.warn("[imoveis] encaminhamento sem linha no histórico", { organization_id: ctx.organizationId });
    }
    const { error: erroAuditoria } = await ctx.supabase.from("api_audit_log").insert({
      action: ACAO_LEAD_ENCAMINHADO,
      organization_id: ctx.organizationId,
      actor_api_token_id: null,
      resource_type: "imoveis_encaminhamento",
      resource_id: encaminhamento,
      request_id: ctx.requestId,
      metadata: { tipo: entrada.tipo, lead_id: lead, corretor_user_id: passagem.assigned_to, na_fila: passagem.queued },
    });
    if (erroAuditoria) logger.warn("[imoveis] encaminhamento sem auditoria", { organization_id: ctx.organizationId });

    // 4. O resumo ao corretor, que espera o horário e o corretor.
    const { error: erroEvento } = await ctx.supabase.rpc("emit_event", {
      p_event_type: EVENTO_RESUMO_AO_CORRETOR,
      p_entity_kind: "imoveis_encaminhamento",
      p_entity_id: encaminhamento,
      p_payload: { organization_id: ctx.organizationId },
      p_organization_id: ctx.organizationId,
    });
    if (erroEvento) throw new Error(`encaminhar_falhou: ${erroEvento.message}`);

    return {
      encaminhado: true,
      corretor_definido: passagem.assigned_to !== null,
      resumo_sai_em: enviarEm.toISOString(),
      orientacao: ORIENTACAO,
    };
  },
};

/** Para o agregador (`./index.ts`). Fora do catálogo quando o módulo está desligado. */
export const encaminhamentoTools = [crmEncaminharAoCorretor] as const;
