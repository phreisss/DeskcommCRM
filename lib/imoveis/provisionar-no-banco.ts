/**
 * Provisionamento do perfil imobiliário (M00) — o ADAPTADOR do banco.
 *
 * Fino de propósito: lê o estado da empresa, entrega ao plano puro
 * (`planejarProvisionamento`) e aplica as ações. Toda regra mora no plano.
 *
 * ⚠️ Recebe o cliente de SERVIÇO (bypassa RLS): toda consulta filtra
 * `organization_id` à mão, e o id vem do argumento do script — quem roda é o
 * dono do servidor, nunca uma requisição.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ETAPAS_IMOBILIARIAS, type EtapaDoPerfil, type ProtecaoDeEnvio } from "./perfil-imobiliario";
import {
  planejarProvisionamento,
  type AcaoDeProvisionamento,
  type EstadoDaEmpresa,
  type OpcoesDoProvisionamento,
} from "./provisionar";

const PASSO = 1000;

function falhou(onde: string, erro: { message: string } | null): never {
  throw new Error(`provisionar imobiliária: ${onde} — ${erro?.message ?? "sem detalhe"}`);
}

/** Posição da etapa no quadro: a ordem do PERFIL, não a de criação. */
function posicaoDa(etapa: EtapaDoPerfil): number {
  return (ETAPAS_IMOBILIARIAS.findIndex((e) => e.slug === etapa.slug) + 1) * PASSO;
}

function linhaDaEtapa(organizationId: string, pipelineId: string, etapa: EtapaDoPerfil) {
  return {
    organization_id: organizationId,
    pipeline_id: pipelineId,
    name: etapa.nome,
    slug: etapa.slug,
    position: posicaoDa(etapa),
    agent_stage_hint: etapa.passo,
    // Derivados do passo — o CHECK `crm_stages_hint_coerente_com_won_lost` vigia.
    is_won: etapa.passo === "won",
    is_lost: etapa.passo === "lost",
  };
}

export async function lerEstadoDaEmpresa(db: SupabaseClient, organizationId: string): Promise<EstadoDaEmpresa> {
  const [funis, etapas, negocios, agentes, teto, numeros, knobs, modulos] = await Promise.all([
    db.from("crm_pipelines").select("id, slug, is_default, is_archived, vocabulary").eq("organization_id", organizationId),
    db.from("crm_stages").select("pipeline_id, slug, name").eq("organization_id", organizationId),
    db.from("crm_leads").select("pipeline_id").eq("organization_id", organizationId),
    db
      .from("ai_agents")
      .select("id, name, model, is_default, published_version_id, ai_agent_versions!ai_agents_published_version_id_fkey(model)")
      .eq("organization_id", organizationId)
      .is("archived_at", null),
    db.from("ai_budgets").select("monthly_limit_cents").eq("organization_id", organizationId).maybeSingle(),
    db.from("channel_sessions").select("id").eq("organization_id", organizationId),
    db
      .from("channel_knobs")
      .select("channel_session_id, window_start_hour, window_end_hour, prospeccao_dias, conversas_novas_por_hora")
      .eq("organization_id", organizationId),
    db.from("organization_modules").select("modulo, estado").eq("organization_id", organizationId),
  ]);
  for (const [onde, r] of Object.entries({ funis, etapas, negocios, agentes, teto, numeros, knobs, modulos })) {
    if (r.error) falhou(`leitura de ${onde}`, r.error);
  }

  const negociosPorFunil = new Map<string, number>();
  for (const n of negocios.data ?? []) {
    negociosPorFunil.set(n.pipeline_id, (negociosPorFunil.get(n.pipeline_id) ?? 0) + 1);
  }
  const knobsPorNumero = new Map((knobs.data ?? []).map((k) => [k.channel_session_id, k]));

  return {
    funis: (funis.data ?? []).map((f) => ({
      id: f.id,
      slug: f.slug,
      ehPadrao: f.is_default,
      arquivado: f.is_archived,
      negocios: negociosPorFunil.get(f.id) ?? 0,
      vocabulario: (f.vocabulary ?? {}) as Record<string, unknown>,
      etapas: (etapas.data ?? []).filter((e) => e.pipeline_id === f.id).map((e) => ({ slug: e.slug, nome: e.name })),
    })),
    agentes: (agentes.data ?? []).map((a) => {
      // O modelo que ATENDE é o da versão publicada; a coluna do agente vale
      // enquanto ele é rascunho.
      const versao = a.ai_agent_versions as { model: string } | { model: string }[] | null;
      const publicado = Array.isArray(versao) ? versao[0]?.model : versao?.model;
      return { id: a.id, nome: a.name, modelo: publicado ?? a.model, ehPadrao: a.is_default };
    }),
    tetoMensalCents: teto.data?.monthly_limit_cents ?? null,
    numeros: (numeros.data ?? []).map((n) => {
      const k = knobsPorNumero.get(n.id);
      const protecao: ProtecaoDeEnvio | null =
        k && k.window_start_hour !== null && k.window_end_hour !== null && k.conversas_novas_por_hora !== null
          ? {
              window_start_hour: k.window_start_hour,
              window_end_hour: k.window_end_hour,
              prospeccao_dias: k.prospeccao_dias ?? [],
              conversas_novas_por_hora: k.conversas_novas_por_hora,
            }
          : null;
      return { channelSessionId: n.id, protecao };
    }),
    modulosDesligados: (modulos.data ?? []).filter((m) => m.estado !== "ligado").map((m) => m.modulo),
  };
}

function promptDaLia(nome: string, imobiliaria: string): string {
  return (
    `Você é ${nome}, atendente virtual da ${imobiliaria}, uma imobiliária. ` +
    `Atenda com cordialidade, entenda o que o cliente procura (comprar, alugar ou anunciar um imóvel) ` +
    `e, quando a conversa pedir, passe para um corretor da equipe.`
  );
}

async function aplicarAcao(
  db: SupabaseClient,
  organizationId: string,
  acao: AcaoDeProvisionamento,
): Promise<string | null> {
  switch (acao.tipo) {
    case "criar_funil": {
      // Tira o padrão dos outros ANTES: `uniq_crm_pipelines_org_default` aceita um só.
      const solta = await db
        .from("crm_pipelines")
        .update({ is_default: false })
        .eq("organization_id", organizationId)
        .eq("is_default", true);
      if (solta.error) falhou("tirar o padrão dos outros funis", solta.error);
      const { data: ultimo } = await db
        .from("crm_pipelines")
        .select("position")
        .eq("organization_id", organizationId)
        .order("position", { ascending: false })
        .limit(1)
        .maybeSingle();
      const criado = await db
        .from("crm_pipelines")
        .insert({
          organization_id: organizationId,
          name: acao.nome,
          slug: acao.slug,
          is_default: true,
          position: Number(ultimo?.position ?? 0) + PASSO,
          vocabulary: acao.vocabulario,
        })
        .select("id")
        .single();
      if (criado.error) falhou("criar o funil", criado.error);
      const etapas = await db
        .from("crm_stages")
        .insert(acao.etapas.map((e) => linhaDaEtapa(organizationId, criado.data.id, e)));
      if (etapas.error) falhou("criar as etapas", etapas.error);
      return null;
    }
    case "criar_etapas": {
      const r = await db.from("crm_stages").insert(acao.etapas.map((e) => linhaDaEtapa(organizationId, acao.funilId, e)));
      if (r.error) falhou("completar as etapas", r.error);
      return null;
    }
    case "tornar_padrao": {
      const solta = await db
        .from("crm_pipelines")
        .update({ is_default: false })
        .eq("organization_id", organizationId)
        .eq("is_default", true);
      if (solta.error) falhou("tirar o padrão dos outros funis", solta.error);
      const r = await db.from("crm_pipelines").update({ is_default: true }).eq("organization_id", organizationId).eq("id", acao.funilId);
      if (r.error) falhou("tornar o funil padrão", r.error);
      return null;
    }
    case "arquivar_funil": {
      const r = await db
        .from("crm_pipelines")
        .update({ is_archived: true, is_default: false })
        .eq("organization_id", organizationId)
        .eq("id", acao.funilId);
      if (r.error) falhou("arquivar o funil semeado", r.error);
      return null;
    }
    case "criar_agente": {
      const { data: org } = await db.from("organizations").select("display_name").eq("id", organizationId).maybeSingle();
      const r = await db.from("ai_agents").insert({
        organization_id: organizationId,
        name: acao.nome,
        model: acao.modelo,
        system_prompt: promptDaLia(acao.nome, org?.display_name ?? "imobiliária"),
        is_default: true,
      });
      if (r.error) falhou("criar o agente", r.error);
      return `Agente ${acao.nome} criado como rascunho: publique em Agente de IA depois de conectar o número.`;
    }
    case "ajustar_modelo_do_agente": {
      const r = await db.from("ai_agents").update({ model: acao.modelo }).eq("organization_id", organizationId).eq("id", acao.agenteId);
      if (r.error) falhou("ajustar o modelo do agente", r.error);
      return `Modelo do agente trocado para ${acao.modelo}. Se ele já estava publicado, publique uma versão nova em Agente de IA para a troca valer no atendimento.`;
    }
    case "definir_teto": {
      const r = await db
        .from("ai_budgets")
        .upsert({ organization_id: organizationId, monthly_limit_cents: acao.tetoMensalCents }, { onConflict: "organization_id" });
      if (r.error) falhou("gravar o teto de gasto", r.error);
      return null;
    }
    case "proteger_numero": {
      const r = await db.from("channel_knobs").upsert(
        {
          organization_id: organizationId,
          channel_session_id: acao.channelSessionId,
          window_start_hour: acao.protecao.window_start_hour,
          window_end_hour: acao.protecao.window_end_hour,
          prospeccao_dias: [...acao.protecao.prospeccao_dias],
          conversas_novas_por_hora: acao.protecao.conversas_novas_por_hora,
        },
        { onConflict: "organization_id,channel_session_id" },
      );
      if (r.error) falhou("gravar a proteção de envio", r.error);
      return null;
    }
    case "desligar_modulos": {
      const r = await db.from("organization_modules").upsert(
        acao.modulos.map((modulo) => ({ organization_id: organizationId, modulo, estado: "desligado" })),
        { onConflict: "organization_id,modulo" },
      );
      if (r.error) falhou("desligar os módulos da empresa", r.error);
      return null;
    }
  }
}

export interface ResultadoDoProvisionamento {
  acoes: AcaoDeProvisionamento[];
  avisos: string[];
}

/** Lê, planeja e aplica. Rodar de novo sobre a mesma empresa devolve `acoes: []`. */
export async function provisionarImobiliaria(
  db: SupabaseClient,
  organizationId: string,
  opcoes: OpcoesDoProvisionamento,
): Promise<ResultadoDoProvisionamento> {
  const { data: org, error } = await db.from("organizations").select("id").eq("id", organizationId).maybeSingle();
  if (error) falhou("leitura da empresa", error);
  if (!org) throw new Error(`provisionar imobiliária: empresa ${organizationId} não existe`);

  const acoes = planejarProvisionamento(await lerEstadoDaEmpresa(db, organizationId), opcoes);
  const avisos: string[] = [];
  for (const acao of acoes) {
    const aviso = await aplicarAcao(db, organizationId, acao);
    if (aviso) avisos.push(aviso);
  }
  return { acoes, avisos };
}
