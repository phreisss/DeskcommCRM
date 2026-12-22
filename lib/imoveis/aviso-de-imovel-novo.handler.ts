import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { decidePacing } from "@/lib/agent-engine/pacing/engine";
import { loadChannelKnobs, loadPacingState, recordSend } from "@/lib/agent-engine/pacing/store";
import { beginServiceAtOrigin } from "@/lib/atendimento/origem";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";
import { createSupabaseAvisoDb } from "@/lib/escalacao/aviso-ao-suporte";
import { criarTransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte.handler";
import type { EventHandler } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  casarImovelNovo,
  EVENTO_AVISO_DE_IMOVEL_NOVO,
  EVENTO_IMOVEL_NOVO,
  enviarAvisoDeImovelNovo,
  HANDLER_CASAMENTO_DO_IMOVEL_NOVO,
  HANDLER_ENVIO_DO_AVISO,
  HANDLER_RESPOSTA_AO_AVISO,
  registrarRespostaAoAviso,
  type DepsDoEnvio,
} from "./aviso-de-imovel-novo.servidor";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * A proteção do número, a mesma da campanha: throttle, aquecimento e teto
 * diário do canal. O aviso é disparo (não resposta), então lê a janela de
 * disparo do número — e o teto próprio do M08 (30/h) já foi conferido antes.
 */
function ritmoDoCanal(admin: Admin): DepsDoEnvio["ritmoDoCanal"] {
  return async (org, canalId, agora) => {
    const pool = getRequestPool();
    const k = await loadChannelKnobs(pool, org, canalId);
    const { data: canal } = await admin
      .from("channel_sessions")
      .select("daily_message_limit, provider")
      .eq("organization_id", org)
      .eq("id", canalId)
      .maybeSingle();
    const linha = canal as { daily_message_limit: number | null; provider: string | null } | null;
    const estado = await loadPacingState(pool, org, canalId, {
      now: agora,
      timezone: k.knobs.timezone,
      numberActivatedAt: k.numberActivatedAt,
    });
    const decisao = decidePacing({
      now: agora,
      knobs: k.knobs,
      state: estado,
      crmDailyLimit: linha?.daily_message_limit ?? null,
      banRisk: canalTemRiscoDeBanimento(linha?.provider ?? null),
    });
    if (decisao.allow) return { pode: true };
    return { pode: false, tentarEm: decisao.nextAllowedAt };
  };
}

/** A saída canônica: abre o atendimento no número e manda pelo `sendMessageHandler`. */
function enviar(admin: Admin): DepsDoEnvio["enviar"] {
  return async (pedido) => {
    const boundary = await beginServiceAtOrigin(admin, pedido.org, pedido.contactId, pedido.channelSessionId);
    const mensagem = await sendMessageHandler(
      admin,
      {
        organization_id: pedido.org,
        serviceBoundary: boundary,
        proactiveContext: { organizationId: pedido.org, contactId: pedido.contactId },
        actor: { type: "webhook_source", id: HANDLER_ENVIO_DO_AVISO },
        requestId: pedido.chave,
      } as Parameters<typeof sendMessageHandler>[1],
      {
        conversation_id: boundary.conversation_id,
        type: "text",
        body: pedido.texto,
        metadata: { source: "imobiliario.aviso_de_imovel_novo", idempotency_key: pedido.chave },
      } as Parameters<typeof sendMessageHandler>[2],
    );
    // O desfecho vem do ESTADO da mensagem: o handler marca `failed` e devolve normalmente.
    if ((mensagem as { status?: string }).status === "failed") return { ok: false, motivo: "provedor_recusou" };
    await recordSend(getRequestPool(), pedido.org, pedido.channelSessionId, new Date());
    return { ok: true, conversationId: boundary.conversation_id };
  };
}

/** Imóvel novo → avisos na fila. Não sai para fora, mas numa organização parada nada deve nascer. */
export const casamentoDoImovelNovoHandler: EventHandler = {
  key: HANDLER_CASAMENTO_DO_IMOVEL_NOVO,
  events: [EVENTO_IMOVEL_NOVO],
  naOrgParada: "pula",
  async handle(row) {
    try {
      return await casarImovelNovo({ supabase: createAdminClient(), clock: () => new Date() }, row);
    } catch {
      return { consumer_key: HANDLER_CASAMENTO_DO_IMOVEL_NOVO, status: "error", detail: "casamento_falhou" };
    }
  },
};

/** O aviso ao cliente pelo WhatsApp. Sai para fora: numa organização parada, é pulado e não volta. */
export const envioDoAvisoDeImovelNovoHandler: EventHandler = {
  key: HANDLER_ENVIO_DO_AVISO,
  events: [EVENTO_AVISO_DE_IMOVEL_NOVO],
  naOrgParada: "pula",
  async handle(row) {
    try {
      const admin = createAdminClient();
      return await enviarAvisoDeImovelNovo(
        { supabase: admin, clock: () => new Date(), ritmoDoCanal: ritmoDoCanal(admin), enviar: enviar(admin) },
        row,
      );
    } catch {
      // Sem telefone nem texto nos logs do evento.
      return { consumer_key: HANDLER_ENVIO_DO_AVISO, status: "error", detail: "envio_falha_persistencia" };
    }
  },
};

/** A resposta do cliente ao aviso: marca e avisa o corretor dono. */
export const respostaAoAvisoDeImovelNovoHandler: EventHandler = {
  key: HANDLER_RESPOSTA_AO_AVISO,
  events: ["message.received"],
  naOrgParada: "pula",
  async handle(row) {
    try {
      const admin = createAdminClient();
      return await registrarRespostaAoAviso(
        {
          supabase: admin,
          clock: () => new Date(),
          carregaCanal: createSupabaseAvisoDb(admin).carregaCanal,
          transporte: await criarTransporteDoAviso(admin),
        },
        row,
      );
    } catch {
      return { consumer_key: HANDLER_RESPOSTA_AO_AVISO, status: "error", detail: "resposta_falha_persistencia" };
    }
  },
};
