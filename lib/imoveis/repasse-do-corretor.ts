/**
 * O REPASSE SEM O "OK" (ticket M07) — o consumidor de `imobiliario.prazo_do_ok`,
 * que o envio do resumo ao corretor (M06) põe na fila logo depois de enviar.
 *
 * ─── Quando age ────────────────────────────────────────────────────────────
 *
 *   - regra desligada nas configurações do módulo (o padrão): não faz nada;
 *   - o corretor já respondeu "ok" (`confirmado_em`): não faz nada;
 *   - antes do vencimento: volta para a fila com hora marcada, sem contar
 *     tentativa. O vencimento é calculado AQUI, a cada conferência, a partir do
 *     envio do resumo e do prazo ATUAL da configuração, contando só o horário
 *     comercial — mudar o prazo vale na hora, inclusive para resumos já
 *     enviados;
 *   - vencido: a conversa passa ao próximo corretor do rodízio do número,
 *     pulando quem já recebeu este cliente e quem não tem WhatsApp no perfil
 *     (não receberia o resumo), e um resumo novo é pedido para ele
 *     (o mesmo consumidor do M06 manda, pelo mesmo número). Sem ninguém que
 *     ainda não tenha recebido, a conversa fica SEM DONO, na fila, e para ali —
 *     recomeçar a volta seria o laço que o ticket proíbe.
 *
 * Em todo repasse o gestor é avisado na Central (`agent_inbox_items`), com o
 * nome do cliente, e o negócio ganha uma linha no histórico.
 *
 * ─── Uma vez só ────────────────────────────────────────────────────────────
 *
 * `repassado_em` é marcado com compare-and-set ANTES de mexer na conversa: dois
 * drenos com o mesmo evento, só um repassa. E a troca de dono confere o dono
 * esperado (`fn_conversation_assign` com `p_enforce_expected`): se alguém da
 * equipe pegou a conversa nesse meio tempo, a decisão da pessoa vence.
 *
 * Service role passa por cima da RLS: TODA consulta filtra `organization_id`,
 * que vem da linha do `event_log`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { escolherProximoCorretor, vencimentoDoPrazo } from "@/lib/imoveis/confirmacao";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";
import { EVENTO_RESUMO_AO_CORRETOR } from "@/lib/mcp/tools/encaminhamento";
import { loadEligibleAttendants } from "@/lib/routing/eligibles";

export const HANDLER_PRAZO_DO_OK = "imobiliario-prazo-do-ok.v1";
export const ACAO_LEAD_REPASSADO = "imobiliario.lead_repassado";
export const ATIVIDADE_CORRETOR_NAO_CONFIRMOU = "corretor_nao_confirmou";
/** O `ref_kind` do aviso na Central: um aviso por encaminhamento vencido. */
export const REF_DO_AVISO = "imobiliario_encaminhamento";

export interface DepsDoRepasse {
  supabase: SupabaseClient;
  clock(): Date;
}

interface Encaminhamento {
  id: string;
  contact_id: string;
  lead_id: string | null;
  conversation_id: string | null;
  tipo: string;
  /** `null` depois que o contato foi anonimizado (seção de LGPD do módulo, migration 9726). */
  dados: ({ nome?: string } & Record<string, unknown>) | null;
  corretor_user_id: string | null;
  resumo_enviado_em: string | null;
  confirmado_em: string | null;
  repassado_em: string | null;
}

const resultado = (status: HandlerResult["status"], extra: Partial<HandlerResult> = {}): HandlerResult => ({
  consumer_key: HANDLER_PRAZO_DO_OK,
  status,
  ...extra,
});

export async function conferirPrazoDoOk(deps: DepsDoRepasse, row: EventRow): Promise<HandlerResult> {
  const db = deps.supabase;
  const org = row.organization_id;
  if (!row.entity_id) return resultado("skipped", { detail: "sem_encaminhamento" });

  const { data: linha, error } = await db
    .from("imoveis_encaminhamentos")
    .select("id, contact_id, lead_id, conversation_id, tipo, dados, corretor_user_id, resumo_enviado_em, confirmado_em, repassado_em")
    .eq("organization_id", org)
    .eq("id", row.entity_id)
    .maybeSingle();
  if (error) return resultado("error", { detail: "leitura_falhou" });
  const enc = linha as Encaminhamento | null;
  if (!enc) return resultado("skipped", { detail: "encaminhamento_inexistente" });
  if (enc.confirmado_em) return resultado("skipped", { detail: "ja_confirmado" });
  if (enc.repassado_em) return resultado("skipped", { detail: "ja_repassado" });
  if (!enc.resumo_enviado_em) return resultado("skipped", { detail: "resumo_nao_enviado" });

  const { data: config } = await db
    .from("imobiliario_configuracoes")
    .select("repasse_ligado, prazo_do_ok_minutos")
    .eq("organization_id", org)
    .maybeSingle();
  const regra = config as { repasse_ligado: boolean; prazo_do_ok_minutos: number } | null;
  if (!regra?.repasse_ligado) return resultado("skipped", { detail: "regra_desligada" });

  const { data: organizacao } = await db.from("organizations").select("timezone").eq("id", org).maybeSingle();
  const fuso = (organizacao as { timezone: string | null } | null)?.timezone ?? null;
  const agora = deps.clock();
  const vence = vencimentoDoPrazo(new Date(enc.resumo_enviado_em), regra.prazo_do_ok_minutos, fuso);
  if (vence.getTime() > agora.getTime()) return resultado("retry", { retry_at: vence.toISOString() });

  // Uma vez só: quem marca repassa.
  const { data: marcadas } = await db
    .from("imoveis_encaminhamentos")
    .update({ repassado_em: agora.toISOString() })
    .eq("organization_id", org)
    .eq("id", enc.id)
    .is("confirmado_em", null)
    .is("repassado_em", null)
    .select("id");
  if (!marcadas || (marcadas as unknown[]).length === 0) return resultado("skipped", { detail: "ja_resolvido" });

  const { data: conversa } = enc.conversation_id
    ? await db
        .from("conversations")
        .select("channel_session_id, assigned_to_user_id")
        .eq("organization_id", org)
        .eq("id", enc.conversation_id)
        .maybeSingle()
    : { data: null };
  const c = conversa as { channel_session_id: string; assigned_to_user_id: string | null } | null;
  if (!c || !enc.conversation_id) return resultado("skipped", { detail: "conversa_inexistente" });

  // Quem já recebeu ESTE cliente (cada repasse deixa uma linha de encaminhamento).
  const { data: anteriores } = await db
    .from("imoveis_encaminhamentos")
    .select("corretor_user_id")
    .eq("organization_id", org)
    .eq("conversation_id", enc.conversation_id);
  const jaReceberam = ((anteriores ?? []) as Array<{ corretor_user_id: string | null }>)
    .map((r) => r.corretor_user_id)
    .filter((id): id is string => typeof id === "string");

  let elegiveis: Awaited<ReturnType<typeof loadEligibleAttendants>> = [];
  try {
    elegiveis = await loadEligibleAttendants(db, org, agora, { kind: "conversation_channel", channelSessionId: c.channel_session_id });
  } catch (erro) {
    // Sem a lista, ninguém é escolhido: a conversa fica sem dono, com aviso —
    // nunca presa com quem não respondeu.
    logger.warn("[imoveis] elegíveis do repasse indisponíveis", {
      organization_id: org,
      detalhe: (erro instanceof Error ? erro.message : String(erro)).slice(0, 120),
    });
  }
  // Só quem pode RECEBER o resumo entra na escolha: sem WhatsApp no perfil o
  // resumo não sai, o prazo nunca começaria a contar e o cliente ficaria parado
  // com uma pessoa que nem sabe que o recebeu.
  const comWhatsapp = await membrosComWhatsapp(db, org, elegiveis.map((c) => c.userId));
  const proximo = escolherProximoCorretor(
    elegiveis.filter((c) => comWhatsapp.has(c.userId)),
    jaReceberam,
  );

  const { error: erroDono, data: trocadas } = await db.rpc("fn_conversation_assign", {
    p_organization_id: org,
    p_conversation_id: enc.conversation_id,
    p_to_user_id: proximo as string,
    p_reason: proximo ? "transfer" : "release",
    p_expected_assignee: enc.corretor_user_id as string,
    p_enforce_expected: true,
  });
  if (erroDono) return resultado("error", { detail: "troca_de_dono_falhou" });
  // Alguém da equipe pegou a conversa entre o envio e o vencimento: a pessoa vence.
  if (!trocadas || (trocadas as unknown[]).length === 0) return resultado("skipped", { detail: "dono_mudou" });

  if (proximo) {
    const { data: novo, error: erroNovo } = await db
      .from("imoveis_encaminhamentos")
      .insert({
        organization_id: org,
        contact_id: enc.contact_id,
        lead_id: enc.lead_id,
        conversation_id: enc.conversation_id,
        tipo: enc.tipo,
        dados: enc.dados ?? {},
        enviar_em: agora.toISOString(),
      })
      .select("id")
      .single();
    if (erroNovo || !novo) return resultado("error", { detail: "novo_encaminhamento_falhou" });
    const { error: erroEvento } = await db.rpc("emit_event", {
      p_event_type: EVENTO_RESUMO_AO_CORRETOR,
      p_entity_kind: "imoveis_encaminhamento",
      p_entity_id: (novo as { id: string }).id,
      p_payload: { organization_id: org },
      p_organization_id: org,
    });
    if (erroEvento) return resultado("error", { detail: "resumo_nao_agendado" });
  }

  const { data: contato } = await db
    .from("contacts")
    .select("display_name")
    .eq("organization_id", org)
    .eq("id", enc.contact_id)
    .maybeSingle();
  const nome = enc.dados?.nome ?? (contato as { display_name: string | null } | null)?.display_name ?? "Cliente";

  await avisarGestor(db, org, enc.id, nome, regra.prazo_do_ok_minutos, proximo !== null);

  if (enc.lead_id) {
    const r = await emitLeadActivity(db, {
      organizationId: org,
      leadId: enc.lead_id,
      contactId: enc.contact_id,
      type: ATIVIDADE_CORRETOR_NAO_CONFIRMOU,
      sourceModule: "imobiliario",
      sourceId: enc.id,
      // O produto agiu (o prazo venceu), não uma pessoa: vira `system` no histórico,
      // como a lista de espera e as automações.
      actor: { type: "webhook_source", id: HANDLER_PRAZO_DO_OK },
      reason: proximo ? "Corretor não confirmou no prazo; cliente passou ao próximo" : "Nenhum corretor confirmou; cliente ficou sem dono",
      payload: { de: enc.corretor_user_id, para: proximo },
    });
    if (!r.ok) logger.warn("[imoveis] repasse sem linha no histórico", { organization_id: org });
  }
  const { error: erroAuditoria } = await db.from("api_audit_log").insert({
    action: ACAO_LEAD_REPASSADO,
    organization_id: org,
    resource_type: "imoveis_encaminhamento",
    resource_id: enc.id,
    metadata: { de: enc.corretor_user_id, para: proximo, prazo_minutos: regra.prazo_do_ok_minutos },
  });
  if (erroAuditoria) logger.warn("[imoveis] repasse sem auditoria", { organization_id: org });

  return resultado("ok", { detail: proximo ? "repassado" : "sem_dono" });
}

/** Dos `ids`, os membros ativos com WhatsApp no perfil. Erro de leitura: ninguém (fica sem dono, com aviso). */
async function membrosComWhatsapp(db: SupabaseClient, org: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await db
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", org)
    .is("revoked_at", null)
    .not("whatsapp_e164", "is", null)
    .in("user_id", ids);
  if (error) {
    logger.warn("[imoveis] WhatsApp dos corretores indisponível no repasse", { organization_id: org });
    return new Set();
  }
  return new Set(((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id));
}

/**
 * O aviso ao gestor na Central. `kind: "other"` não exige mexer no CHECK do
 * núcleo (molde de `lib/hotelaria/avisos.ts`). Nunca lança: o repasse já
 * aconteceu, e um aviso que não abre vira log.
 */
async function avisarGestor(
  db: SupabaseClient,
  org: string,
  encaminhamentoId: string,
  nome: string,
  prazo: number,
  repassado: boolean,
): Promise<void> {
  const title = repassado
    ? `${nome} passou para outro corretor`
    : `Ninguém confirmou o atendimento de ${nome}`;
  const body = repassado
    ? `O corretor não respondeu "ok" ao resumo em ${prazo} minutos de horário comercial. ` +
      "A conversa foi passada ao próximo corretor do rodízio, que recebeu um resumo novo."
    : `Todos os corretores do número deixaram passar o prazo de ${prazo} minutos. ` +
      "A conversa está sem dono, na fila do Inbox: atribua a alguém da equipe.";
  try {
    const { error } = await db.from("agent_inbox_items").insert({
      organization_id: org,
      kind: "other",
      severity: "warn",
      status: "open",
      ref_kind: REF_DO_AVISO,
      ref_id: encaminhamentoId,
      title,
      body,
    });
    if (error) throw new Error(error.message);
  } catch (erro) {
    logger.error("[imoveis] aviso do repasse não abriu", {
      organization_id: org,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
}
