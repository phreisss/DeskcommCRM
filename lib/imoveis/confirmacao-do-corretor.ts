/**
 * O "OK" DO CORRETOR ENTRA AQUI (ticket M07) — antes de virar contato.
 *
 * O corretor recebe o resumo (M06) no WhatsApp dele, mandado pelo número da
 * imobiliária, e responde "ok" para esse mesmo número. Sem este corte, a
 * resposta seguiria o caminho de qualquer mensagem: o corretor viraria CONTATO,
 * ganharia uma CONVERSA (e o pedido de rodízio que nasce com ela) e a atendente
 * de IA poderia responder a ele. Por isso os três ingestores perguntam aqui
 * ANTES de `upsertContact`, no mesmo ponto do corte das respostas ao aviso de
 * caso (`consumirRespostaDoSuporteNoWhatsApp`).
 *
 * Só é consumida a mensagem que é "ok" (`ehConfirmacaoDoCorretor`) E vem do
 * WhatsApp do perfil de um membro que recebeu um resumo que ainda espera
 * confirmação, pela mesma conexão. Qualquer outra coisa — outro texto do corretor, um "ok" sem resumo
 * pendente — devolve `false` e segue o caminho normal.
 *
 * Nunca lança: isto roda dentro do webhook de mensagem, e uma leitura acessória
 * não pode derrubar a ingestão. Sem o módulo instalado a tabela não existe e a
 * leitura falha: a resposta é `false`, como para qualquer cliente.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import type { ChatIdentidade } from "@/lib/escalacao/numero-interno-de-aviso";
import { ehConfirmacaoDoCorretor } from "@/lib/imoveis/confirmacao";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { moverLeadParaEtapaDeHandoff } from "@/lib/leads/handoff-stage-move";
import { logger } from "@/lib/logger";

/** A etapa do perfil imobiliário (M00) para onde o negócio vai quando o corretor confirma. */
export const SLUG_EM_ATENDIMENTO = "em_atendimento";
export const ATIVIDADE_CORRETOR_CONFIRMOU = "corretor_confirmou";
export const ACAO_CORRETOR_CONFIRMOU = "imobiliario.corretor_confirmou";

export interface MensagemTalvezDoCorretor {
  organizationId: string;
  channelSessionId: string;
  identidade: ChatIdentidade;
  texto: string | null;
}

export async function consumirConfirmacaoDoCorretor(
  admin: SupabaseClient,
  msg: MensagemTalvezDoCorretor,
): Promise<boolean> {
  // A pergunta barata primeiro: o texto não é "ok" ⇒ nenhuma ida ao banco.
  if (!ehConfirmacaoDoCorretor(msg.texto)) return false;
  if (msg.identidade.kind !== "phone" && msg.identidade.kind !== "lid") return false;
  if (!msg.identidade.phone) return false;

  try {
    // Quem é este número: o membro ATIVO da organização com esse WhatsApp no
    // perfil. O número não é copiado para o encaminhamento (dado pessoal a mais
    // numa tabela ligada ao contato); `corretor_user_id` já diz quem recebeu.
    const { data: membros, error: erroMembro } = await admin
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", msg.organizationId)
      .is("revoked_at", null)
      .in("whatsapp_e164", phoneLookupVariants(msg.identidade.phone));
    if (erroMembro) throw new Error(erroMembro.message);
    const corretores = ((membros ?? []) as Array<{ user_id: string }>).map((m) => m.user_id);
    if (corretores.length === 0) return false;

    const { data, error } = await admin
      .from("imoveis_encaminhamentos")
      .select("id, lead_id, contact_id, corretor_user_id")
      .eq("organization_id", msg.organizationId)
      .eq("canal_session_id", msg.channelSessionId)
      .in("corretor_user_id", corretores)
      .not("resumo_enviado_em", "is", null)
      .is("confirmado_em", null)
      .is("repassado_em", null)
      .order("resumo_enviado_em", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const pendente = data as {
      id: string;
      lead_id: string | null;
      contact_id: string;
      corretor_user_id: string | null;
    } | null;
    if (!pendente) return false;

    // Compare-and-set: o repasse pode ter vencido entre a leitura e a escrita.
    const { data: confirmadas, error: erroConfirma } = await admin
      .from("imoveis_encaminhamentos")
      .update({ confirmado_em: new Date().toISOString() })
      .eq("organization_id", msg.organizationId)
      .eq("id", pendente.id)
      .is("confirmado_em", null)
      .is("repassado_em", null)
      .select("id");
    if (erroConfirma) throw new Error(erroConfirma.message);
    if ((confirmadas ?? []).length === 0) return false;

    // Histórico e auditoria: quem confirmou é o corretor, e nenhum dos dois
    // derruba a confirmação, que já está gravada.
    if (pendente.lead_id) {
      if (pendente.corretor_user_id) {
        const r = await emitLeadActivity(admin, {
          organizationId: msg.organizationId,
          leadId: pendente.lead_id,
          contactId: pendente.contact_id,
          type: ATIVIDADE_CORRETOR_CONFIRMOU,
          sourceModule: "imobiliario",
          sourceId: pendente.id,
          actor: { type: "user", id: pendente.corretor_user_id },
          reason: "Corretor confirmou o recebimento do cliente",
          payload: { encaminhamento_id: pendente.id },
        });
        if (!r.ok) logger.warn("[imobiliario] confirmação sem linha no histórico", { organizationId: msg.organizationId });
      }
      await moverLeadParaEtapaDeHandoff(admin, {
        organizationId: msg.organizationId,
        leadId: pendente.lead_id,
        reason: "corretor_confirmou",
        slugDaEtapa: SLUG_EM_ATENDIMENTO,
      });
    }
    const { error: erroAuditoria } = await admin.from("api_audit_log").insert({
      action: ACAO_CORRETOR_CONFIRMOU,
      organization_id: msg.organizationId,
      actor_user_id: pendente.corretor_user_id,
      resource_type: "imoveis_encaminhamento",
      resource_id: pendente.id,
      metadata: { lead_id: pendente.lead_id, canal_session_id: msg.channelSessionId },
    });
    if (erroAuditoria) logger.warn("[imobiliario] confirmação sem auditoria", { organizationId: msg.organizationId });
    return true;
  } catch (err) {
    logger.warn("[imobiliario] não foi possível conferir o ok do corretor", {
      organizationId: msg.organizationId,
      causa: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
