/**
 * O ENVIO DO RESUMO AO CORRETOR (ticket M06) — o consumidor de
 * `imobiliario.resumo_ao_corretor`, que a ferramenta `crm_encaminhar_ao_corretor`
 * põe na fila.
 *
 * ─── Quando sai ─────────────────────────────────────────────────────────────
 *
 *   - antes de `enviar_em` (fora do horário comercial): volta para a fila com
 *     hora marcada, sem contar tentativa (`status: "retry"`);
 *   - conversa ainda sem corretor (ninguém elegível agora, a distribuição do
 *     número entrega quando alguém abrir o horário): tenta de novo em 5 minutos;
 *   - corretor sem WhatsApp no perfil: não sai, e o motivo fica no evento. A
 *     conversa já está com ele na Central — o resumo é conveniência, não a
 *     única porta;
 *   - uma vez enviado, nunca de novo.
 *
 * ─── Por qual número ───────────────────────────────────────────────────────
 *
 * O da conversa do cliente, a não ser que o gestor tenha escolhido outro em
 * `imobiliario_configuracoes.canal_do_resumo_id` — a imobiliária com dois
 * números (um para clientes, outro só de avisos). O canal é lido e o envio feito
 * pelas MESMAS peças do aviso de caso (`lib/escalacao/aviso-ao-suporte`): este
 * módulo nunca conhece provedor.
 *
 * ─── Sem envio em dobro ────────────────────────────────────────────────────
 *
 * Antes de chamar o transporte, a linha é RESERVADA (compare-and-set em
 * `resumo_enviado_em is null`). Dois drenos com o mesmo evento: só um reserva,
 * só um envia. Se o envio falha, a reserva é desfeita e o evento volta pela
 * escada de tentativas do dreno.
 *
 * Service role passa por cima da RLS: TODA consulta filtra `organization_id`,
 * que vem da linha do `event_log`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import type { CanalDoAviso, TransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte";
import { legendaDoImovel, type PedidoDeBusca } from "@/lib/imoveis/busca-da-lia";
import type { TipoDeImovel } from "@/lib/imoveis/cadastro";
import { resumoAoCorretor, type DadosDaCaptacao, type EntradaDoResumo, type ImovelDeInteresse, type TipoDeEncaminhamento } from "@/lib/imoveis/encaminhamento";
import { logger } from "@/lib/logger";

export const HANDLER_RESUMO_AO_CORRETOR = "imobiliario-resumo-ao-corretor.v1";
/** O evento que o repasse sem o "ok" consome (`lib/imoveis/repasse-do-corretor.ts`, M07). */
export const EVENTO_PRAZO_DO_OK = "imobiliario.prazo_do_ok";
const ESPERA_PELO_CORRETOR_MS = 5 * 60_000;

export interface DepsDoResumo {
  supabase: SupabaseClient;
  carregaCanal(orgId: string, channelSessionId: string): Promise<CanalDoAviso | null>;
  transporte: TransporteDoAviso;
  clock(): Date;
}

interface Encaminhamento {
  id: string;
  contact_id: string;
  conversation_id: string | null;
  tipo: TipoDeEncaminhamento;
  /** `null` depois que o contato foi anonimizado (seção de LGPD do módulo, migration 9726). */
  dados: {
    nome?: string;
    prazo?: string;
    financiamento?: string;
    visita?: string;
    captacao?: DadosDaCaptacao;
  } | null;
  enviar_em: string;
  resumo_enviado_em: string | null;
}

const resultado = (status: HandlerResult["status"], extra: Partial<HandlerResult> = {}): HandlerResult => ({
  consumer_key: HANDLER_RESUMO_AO_CORRETOR,
  status,
  ...extra,
});

/** Os imóveis que a Lia ofereceu na última busca do contato, com a legenda de AGORA. */
async function buscaEImoveis(
  db: SupabaseClient,
  org: string,
  contato: string,
): Promise<{ busca: PedidoDeBusca | null; imoveis: ImovelDeInteresse[] }> {
  const { data: busca } = await db
    .from("imoveis_buscas")
    .select("criterios, codigos_oferecidos")
    .eq("organization_id", org)
    .eq("contact_id", contato)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  // `criterios` é `null` depois que o contato foi anonimizado (LGPD, migration 9726).
  const ultima = busca as { criterios: PedidoDeBusca | null; codigos_oferecidos: string[] } | null;
  if (!ultima) return { busca: null, imoveis: [] };
  const codigos = ultima.codigos_oferecidos ?? [];
  if (codigos.length === 0) return { busca: ultima.criterios, imoveis: [] };

  const { data: itens } = await db
    .from("catalog_products")
    .select("id, codigo, preco_cents, moeda")
    .eq("organization_id", org)
    .in("codigo", codigos);
  const lista = (itens ?? []) as Array<{ id: string; codigo: string; preco_cents: number | string; moeda: string }>;
  const { data: detalhes } = lista.length
    ? await db
        .from("imoveis_detalhes")
        .select("product_id, tipo, quartos, bairro, cidade, link")
        .eq("organization_id", org)
        .in("product_id", lista.map((i) => i.id))
    : { data: [] };
  const detalhePorId = new Map(
    ((detalhes ?? []) as Array<{ product_id: string; tipo: TipoDeImovel; quartos: number | null; bairro: string | null; cidade: string; link: string | null }>).map(
      (d) => [d.product_id, d],
    ),
  );
  // Na ordem em que a Lia ofereceu; imóvel apagado depois sai do resumo, sem inventar legenda.
  const imoveis = codigos.flatMap((codigo) => {
    const item = lista.find((i) => i.codigo === codigo);
    const d = item ? detalhePorId.get(item.id) : undefined;
    if (!item || !d) return [];
    return [{ codigo, legenda: legendaDoImovel({ ...d, preco_cents: Number(item.preco_cents), moeda: item.moeda }) }];
  });
  return { busca: ultima.criterios, imoveis };
}

export async function enviarResumoAoCorretor(deps: DepsDoResumo, row: EventRow): Promise<HandlerResult> {
  const db = deps.supabase;
  const org = row.organization_id;
  if (!row.entity_id) return resultado("skipped", { detail: "sem_encaminhamento" });

  const { data: linha, error } = await db
    .from("imoveis_encaminhamentos")
    .select("id, contact_id, conversation_id, tipo, dados, enviar_em, resumo_enviado_em")
    .eq("organization_id", org)
    .eq("id", row.entity_id)
    .maybeSingle();
  if (error) return resultado("error", { detail: "leitura_falhou" });
  const enc = linha as Encaminhamento | null;
  if (!enc) return resultado("skipped", { detail: "encaminhamento_inexistente" });
  if (enc.resumo_enviado_em) return resultado("skipped", { detail: "ja_enviado" });

  const agora = deps.clock();
  const enviarEm = new Date(enc.enviar_em);
  if (enviarEm.getTime() > agora.getTime()) return resultado("retry", { retry_at: enviarEm.toISOString() });

  const { data: conversa } = enc.conversation_id
    ? await db
        .from("conversations")
        .select("assigned_to_user_id, channel_session_id")
        .eq("organization_id", org)
        .eq("id", enc.conversation_id)
        .maybeSingle()
    : { data: null };
  const c = conversa as { assigned_to_user_id: string | null; channel_session_id: string } | null;
  if (!c) return resultado("skipped", { detail: "conversa_inexistente" });
  if (!c.assigned_to_user_id) {
    return resultado("retry", { retry_at: new Date(agora.getTime() + ESPERA_PELO_CORRETOR_MS).toISOString() });
  }
  const corretor = c.assigned_to_user_id;

  const { data: membro } = await db
    .from("user_organizations")
    .select("whatsapp_e164")
    .eq("organization_id", org)
    .eq("user_id", corretor)
    .is("revoked_at", null)
    .maybeSingle();
  const whatsapp = (membro as { whatsapp_e164: string | null } | null)?.whatsapp_e164 ?? null;
  if (!whatsapp) return resultado("skipped", { detail: "corretor_sem_whatsapp" });

  const { data: config } = await db
    .from("imobiliario_configuracoes")
    .select("canal_do_resumo_id")
    .eq("organization_id", org)
    .maybeSingle();
  const canalId = (config as { canal_do_resumo_id: string | null } | null)?.canal_do_resumo_id ?? c.channel_session_id;
  const canal = await deps.carregaCanal(org, canalId);
  if (!canal || canal.archived_at || canal.desativado) return resultado("skipped", { detail: "numero_indisponivel" });
  const destino = await deps.transporte.resolveDestino(org, canal, whatsapp);
  if (!destino) return resultado("skipped", { detail: "sem_destino" });

  const { data: contato } = await db
    .from("contacts")
    .select("display_name, phone_number")
    .eq("organization_id", org)
    .eq("id", enc.contact_id)
    .maybeSingle();
  const ct = contato as { display_name: string | null; phone_number: string | null } | null;
  const dados = enc.dados ?? {};
  const nome = dados.nome ?? ct?.display_name ?? "Cliente";
  const telefone = ct?.phone_number ?? "";

  let entrada: EntradaDoResumo;
  if (enc.tipo === "captacao" && dados.captacao) {
    entrada = { tipo: "captacao", nome, telefone, captacao: dados.captacao, visita: dados.visita ?? null };
  } else {
    const { busca, imoveis } = await buscaEImoveis(db, org, enc.contact_id);
    entrada = {
      tipo: enc.tipo === "aluguel" ? "aluguel" : "compra",
      nome,
      telefone,
      busca,
      imoveis,
      prazo: dados.prazo ?? null,
      financiamento: dados.financiamento ?? null,
      visita: dados.visita ?? null,
    };
  }

  // Reserva: só quem marca a linha envia.
  const { data: reservada } = await db
    .from("imoveis_encaminhamentos")
    .update({ resumo_enviado_em: agora.toISOString(), corretor_user_id: corretor, canal_session_id: canal.id })
    .eq("organization_id", org)
    .eq("id", enc.id)
    .is("resumo_enviado_em", null)
    .select("id");
  if (!reservada || (reservada as unknown[]).length === 0) return resultado("skipped", { detail: "ja_enviado" });

  try {
    await deps.transporte.envia(org, canal, destino, resumoAoCorretor(entrada));
  } catch (erro) {
    await db
      .from("imoveis_encaminhamentos")
      .update({ resumo_enviado_em: null })
      .eq("organization_id", org)
      .eq("id", enc.id);
    // Sem telefone nem corpo no log (dado pessoal num arquivo que ninguém expurga).
    logger.warn("[imoveis] resumo ao corretor não saiu", {
      organization_id: org,
      detalhe: (erro instanceof Error ? erro.message : String(erro)).slice(0, 120),
    });
    return resultado("error", { detail: "envio_falhou" });
  }

  await db.from("api_audit_log").insert({
    action: "imobiliario.resumo_enviado",
    organization_id: org,
    resource_type: "imoveis_encaminhamento",
    resource_id: enc.id,
    metadata: { corretor_user_id: corretor, canal_session_id: canal.id, tipo: enc.tipo },
  });

  // M07: a conferência do "ok". Sempre agendada — quem decide se a regra está
  // ligada, e qual é o prazo, é o consumidor, na hora (mudar a configuração vale
  // para os resumos que já saíram).
  const { error: erroPrazo } = await db.rpc("emit_event", {
    p_event_type: EVENTO_PRAZO_DO_OK,
    p_entity_kind: "imoveis_encaminhamento",
    p_entity_id: enc.id,
    p_payload: { organization_id: org },
    p_organization_id: org,
  });
  if (erroPrazo) logger.warn("[imoveis] conferência do ok não agendada", { organization_id: org });
  return resultado("ok");
}
