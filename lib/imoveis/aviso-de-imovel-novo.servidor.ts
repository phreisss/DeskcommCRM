/**
 * O IMÓVEL NOVO PARA LEADS ANTIGOS (ticket M08) — o banco e o envio.
 *
 * ─── O caminho ──────────────────────────────────────────────────────────────
 *
 *  1. Todo imóvel que entra (tela, planilha do M04, feed do M09) passa pelo
 *     insert em `imoveis_detalhes`, e um gatilho emite `imobiliario.imovel_novo`
 *     (migration 9728). O gatilho só escreve a linha; nada de rede.
 *  2. `casarImovelNovo` (este arquivo) lê a última busca gravada de cada
 *     contato (M05), fica com os leads ANTIGOS cuja busca combina e que podem
 *     receber, e enfileira um aviso para cada um em `fn_imobiliario_enfileirar_aviso`
 *     — que garante no banco o "1 por lead a cada 7 dias".
 *  3. Cada aviso enfileirado emite `imobiliario.aviso_de_imovel_novo`, e o envio
 *     confere tudo de novo na hora de mandar.
 *
 * Roda no worker (o dreno do `event_log`, sob tsx), por isso não importa
 * `server-only` nem `./servidor`, que o importa: os campos são lidos aqui,
 * como a ferramenta da Lia faz (`lib/mcp/tools/imoveis.ts`).
 *
 * As decisões sobre a pessoa e o imóvel são puras e moram em
 * `aviso-de-imovel-novo.ts`; quem pode receber é a régua da campanha
 * (`motivoParaExcluir`), sem uma segunda lista de vetos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { motivoParaExcluir, recusouMarketing } from "@/lib/campanhas/elegibilidade";
import type { CanalDoAviso, TransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";

import {
  combinaComABusca,
  ehLeadAntigo,
  INTERVALO_ENTRE_AVISOS_DIAS,
  mensagemDoAviso,
  quandoAvisar,
  respostaAoCorretor,
} from "./aviso-de-imovel-novo";
import { TETO_DE_CAMPOS, type CampoPersonalizado, type ValorDeCampo } from "./campos";
import type { Imovel } from "./servidor";

export const EVENTO_IMOVEL_NOVO = "imobiliario.imovel_novo";
export const EVENTO_AVISO_DE_IMOVEL_NOVO = "imobiliario.aviso_de_imovel_novo";
export const HANDLER_CASAMENTO_DO_IMOVEL_NOVO = "imobiliario.casamento_do_imovel_novo";

/** Quantas buscas o casamento lê por imóvel: as mais recentes; uma imobiliária cabe aqui. */
const TETO_DE_BUSCAS = 2000;
/** Ids por consulta `in(...)`: no Supabase real a lista vira URL, e 2.000 UUIDs não cabem. */
const LOTE = 100;

export interface DepsDoCasamento {
  supabase: SupabaseClient;
  clock: () => Date;
}

function resultado(status: HandlerResult["status"], detail?: string): HandlerResult {
  return { consumer_key: HANDLER_CASAMENTO_DO_IMOVEL_NOVO, status, ...(detail ? { detail } : {}) };
}

function emLotes<T>(lista: readonly T[]): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < lista.length; i += LOTE) lotes.push(lista.slice(i, i + LOTE));
  return lotes;
}

interface BuscaGravada {
  contact_id: string;
  lead_id: string | null;
  criterios: unknown;
}
interface ContatoDoAviso {
  id: string;
  phone_number: string | null;
  is_blocked: boolean;
  is_personal: boolean;
  is_anonymized: boolean;
  consent: unknown;
}
interface LeadDoAviso {
  id: string;
  contact_id: string;
  status: string;
  owner_user_id: string | null;
  updated_at: string;
}
interface ConversaDoAviso {
  contact_id: string;
  last_message_at: string | null;
}

/** Lê `colunas` de `tabela` para estes contatos, em lotes, sempre da organização. */
async function lerPorContato<T>(
  db: SupabaseClient,
  tabela: string,
  colunas: string,
  coluna: "id" | "contact_id",
  org: string,
  ids: readonly string[],
): Promise<T[] | null> {
  const linhas: T[] = [];
  for (const lote of emLotes(ids)) {
    const { data, error } = await db.from(tabela).select(colunas).eq("organization_id", org).in(coluna, lote);
    if (error) return null;
    linhas.push(...((data ?? []) as T[]));
  }
  return linhas;
}

const numeroOuNulo = (v: number | string | null) => (v === null ? null : Number(v));

/**
 * O imóvel do aviso, na MESMA forma que a busca da Lia o lê (M05,
 * `lib/mcp/tools/imoveis.ts`): detalhe, item do catálogo (só ativo) e valores
 * dos campos, em três consultas simples. Item desligado no catálogo some, como
 * some da busca. `undefined` = não existe; `null` = não deu para ler.
 */
async function lerImovel(
  db: SupabaseClient,
  org: string,
  id: string,
  apenasAtivo = true,
): Promise<Imovel | undefined | null> {
  let consultaDoItem = db
    .from("catalog_products")
    .select("id, codigo, nome, preco_cents, moeda, fotos")
    .eq("organization_id", org)
    .eq("id", id);
  if (apenasAtivo) consultaDoItem = consultaDoItem.eq("ativo", true);
  const [detalhe, item, valores] = await Promise.all([
    db
      .from("imoveis_detalhes")
      .select("product_id, finalidade, tipo, cidade, bairro, condominio_cents, quartos, suites, vagas, area_m2, link, status, updated_at")
      .eq("organization_id", org)
      .eq("product_id", id)
      .maybeSingle(),
    consultaDoItem.maybeSingle(),
    db
      .from("imoveis_valores")
      .select("campo_id, valor_bool, valor_numero, valor_texto")
      .eq("organization_id", org)
      .eq("product_id", id),
  ]);
  if (detalhe.error || item.error || valores.error) return null;
  const d = detalhe.data as (Omit<Imovel, "id" | "codigo" | "nome" | "descricao" | "preco_cents" | "moeda" | "fotos" | "campos" | "condominio_cents" | "area_m2"> & {
    product_id: string;
    condominio_cents: number | string | null;
    area_m2: number | string | null;
  }) | null;
  const i = item.data as { codigo: string; nome: string; preco_cents: number | string; moeda: string; fotos: string[] | null } | null;
  if (!d || !i) return undefined;

  const campos: Record<string, ValorDeCampo> = {};
  for (const v of (valores.data ?? []) as Array<{ campo_id: string; valor_bool: boolean | null; valor_numero: number | string | null; valor_texto: string | null }>) {
    const valor = v.valor_bool ?? (v.valor_numero !== null ? Number(v.valor_numero) : v.valor_texto);
    if (valor !== null) campos[v.campo_id] = valor;
  }
  return {
    id: d.product_id,
    codigo: i.codigo,
    nome: i.nome,
    descricao: null,
    preco_cents: Number(i.preco_cents),
    moeda: i.moeda,
    fotos: i.fotos ?? [],
    finalidade: d.finalidade,
    tipo: d.tipo,
    cidade: d.cidade,
    bairro: d.bairro,
    condominio_cents: numeroOuNulo(d.condominio_cents),
    quartos: d.quartos,
    suites: d.suites,
    vagas: d.vagas,
    area_m2: numeroOuNulo(d.area_m2),
    link: d.link,
    status: d.status,
    updated_at: d.updated_at,
    campos,
  };
}

/** O consumidor de `imobiliario.imovel_novo`: põe na fila o aviso de cada lead antigo que combina. */
export async function casarImovelNovo(deps: DepsDoCasamento, row: EventRow): Promise<HandlerResult> {
  const db = deps.supabase;
  const org = row.organization_id;
  const productId = row.entity_id;
  if (!org || !productId) return resultado("skipped", "evento_sem_imovel");

  const { data: config, error: erroConfig } = await db
    .from("imobiliario_configuracoes")
    .select("aviso_imovel_novo_ligado, aviso_imovel_novo_prazo_dias")
    .eq("organization_id", org)
    .maybeSingle();
  if (erroConfig) return resultado("error", "configuracao_ilegivel");
  const regra = config as { aviso_imovel_novo_ligado: boolean; aviso_imovel_novo_prazo_dias: number } | null;
  if (!regra?.aviso_imovel_novo_ligado) return resultado("skipped", "automacao_desligada");

  const imovel = await lerImovel(db, org, productId);
  if (imovel === null) return resultado("error", "imovel_ilegivel");
  if (!imovel) return resultado("skipped", "imovel_apagado");
  const { data: lidos, error: erroCampos } = await db
    .from("imoveis_campos")
    .select("id, nome, tipo, opcoes, usar_na_busca, posicao")
    .eq("organization_id", org)
    .order("posicao", { ascending: true })
    .limit(TETO_DE_CAMPOS);
  if (erroCampos) return resultado("error", "campos_ilegiveis");
  const campos = { campos: (lidos ?? []) as CampoPersonalizado[] };

  const { data: buscas, error: erroBuscas } = await db
    .from("imoveis_buscas")
    .select("contact_id, lead_id, criterios")
    .eq("organization_id", org)
    .order("created_at", { ascending: false })
    .limit(TETO_DE_BUSCAS);
  if (erroBuscas) return resultado("error", "buscas_ilegiveis");

  // A ÚLTIMA busca de cada contato é o que ele procura hoje.
  const ultimaDoContato = new Map<string, BuscaGravada>();
  for (const busca of (buscas ?? []) as BuscaGravada[]) {
    if (!ultimaDoContato.has(busca.contact_id)) ultimaDoContato.set(busca.contact_id, busca);
  }
  const compativeis = [...ultimaDoContato.values()].filter((busca) =>
    combinaComABusca(imovel, campos.campos, busca.criterios),
  );
  if (compativeis.length === 0) return resultado("ok", "nenhuma_busca_compativel");

  const ids = compativeis.map((busca) => busca.contact_id);
  const [contatos, leads, conversas] = await Promise.all([
    lerPorContato<ContatoDoAviso>(db, "contacts", "id, phone_number, is_blocked, is_personal, is_anonymized, consent", "id", org, ids),
    lerPorContato<LeadDoAviso>(db, "crm_leads", "id, contact_id, status, owner_user_id, updated_at", "contact_id", org, ids),
    lerPorContato<ConversaDoAviso>(db, "conversations", "contact_id, last_message_at", "contact_id", org, ids),
  ]);
  if (!contatos || !leads || !conversas) return resultado("error", "leads_ilegiveis");

  const agora = deps.clock();
  let enfileirados = 0;
  for (const busca of compativeis) {
    const contato = contatos.find((c) => c.id === busca.contact_id);
    if (!contato) continue;
    const veto = motivoParaExcluir({
      contactId: contato.id,
      telefone: contato.phone_number,
      bloqueado: contato.is_blocked,
      pessoal: contato.is_personal,
      anonimizado: contato.is_anonymized,
      recusouMarketing: recusouMarketing(contato.consent),
    });
    if (veto) continue;

    // O negócio da busca; sem ele, o mais recente do contato.
    const doContato = leads
      .filter((l) => l.contact_id === contato.id)
      .sort((x, y) => y.updated_at.localeCompare(x.updated_at));
    const lead = (busca.lead_id ? doContato.find((l) => l.id === busca.lead_id) : undefined) ?? doContato[0];
    if (!lead) continue;

    const ultimaConversaEm =
      conversas
        .filter((c) => c.contact_id === contato.id && c.last_message_at !== null)
        .map((c) => c.last_message_at as string)
        .sort()
        .at(-1) ?? null;
    if (!ehLeadAntigo({ status: lead.status, ultimaConversaEm }, regra.aviso_imovel_novo_prazo_dias, agora)) continue;

    const { data: desfecho, error } = await db.rpc("fn_imobiliario_enfileirar_aviso", {
      p_org: org,
      p_product: productId,
      p_contact: contato.id,
      p_lead: lead.id,
      p_corretor: lead.owner_user_id,
      p_intervalo_dias: INTERVALO_ENTRE_AVISOS_DIAS,
    });
    if (error) return resultado("error", "aviso_nao_enfileirado");
    if (desfecho === "enfileirado") enfileirados += 1;
  }

  return resultado("ok", `enfileirados=${enfileirados}`);
}

// ═══ O envio ═══════════════════════════════════════════════════════════════

export const HANDLER_ENVIO_DO_AVISO = "imobiliario.envio_do_aviso_de_imovel_novo";
/** O tipo da linha no histórico do negócio. Vocabulário aberto: constante, nunca literal. */
export const ATIVIDADE_IMOVEL_NOVO_AVISADO = "imovel_novo_avisado";
export const ACAO_AVISO_ENVIADO = "imobiliario.aviso_enviado";

/** Número fora do ar: volta a tentar depois, em vez de fabricar mensagem presa em `sending`. */
const ESPERA_DO_NUMERO_FORA_DO_AR_MS = 30 * 60 * 1000;

export type VeredictoDoRitmo = { pode: true } | { pode: false; tentarEm: Date };

export interface PedidoDeEnvio {
  org: string;
  contactId: string;
  channelSessionId: string;
  texto: string;
  /** Idempotência do envio: a mesma chave nunca vira duas mensagens. */
  chave: string;
}

export type DesfechoDoEnvio = { ok: true; conversationId: string } | { ok: false; motivo: string };

export interface DepsDoEnvio extends DepsDoCasamento {
  /** A proteção do número (throttle, warm-up, teto diário do canal). Ritmo é espera, nunca falha. */
  ritmoDoCanal: (org: string, channelSessionId: string, agora: Date) => Promise<VeredictoDoRitmo>;
  /** A porta de saída: em produção, `sendMessageHandler` na conversa do contato. */
  enviar: (pedido: PedidoDeEnvio) => Promise<DesfechoDoEnvio>;
}

function resultadoDoEnvio(
  status: HandlerResult["status"],
  extra: { detail?: string; retry_at?: string } = {},
): HandlerResult {
  return { consumer_key: HANDLER_ENVIO_DO_AVISO, status, ...extra };
}

/** Tira da fila sem mandar, com o motivo. Só mexe no que ainda está pendente. */
async function pular(db: SupabaseClient, org: string, id: string, motivo: string): Promise<HandlerResult> {
  await db
    .from("imoveis_avisos")
    .update({ status: "pulado", motivo })
    .eq("organization_id", org)
    .eq("id", id)
    .eq("status", "pendente");
  return resultadoDoEnvio("skipped", { detail: motivo });
}

interface AvisoDaFila {
  id: string;
  product_id: string;
  contact_id: string;
  lead_id: string | null;
  corretor_user_id: string | null;
  status: string;
}

/**
 * O consumidor de `imobiliario.aviso_de_imovel_novo`. Confere tudo de novo na
 * hora de mandar — entre a fila e o envio podem passar dias (domingo, teto), e
 * nesse tempo a pessoa pode ter pedido para parar, o imóvel pode ter sido
 * vendido e o gestor pode ter desligado a automação. Marca `enviado` ANTES de
 * mandar: envio em dobro é pior que não-envio.
 */
export async function enviarAvisoDeImovelNovo(deps: DepsDoEnvio, row: EventRow): Promise<HandlerResult> {
  const db = deps.supabase;
  const org = row.organization_id;
  const avisoId = row.entity_id;
  if (!org || !avisoId) return resultadoDoEnvio("skipped", { detail: "evento_sem_aviso" });
  const agora = deps.clock();

  const { data: lido, error: erroAviso } = await db
    .from("imoveis_avisos")
    .select("id, product_id, contact_id, lead_id, corretor_user_id, status")
    .eq("organization_id", org)
    .eq("id", avisoId)
    .maybeSingle();
  if (erroAviso) return resultadoDoEnvio("error", { detail: "aviso_ilegivel" });
  const aviso = lido as AvisoDaFila | null;
  if (!aviso) return resultadoDoEnvio("skipped", { detail: "aviso_apagado" });
  if (aviso.status !== "pendente") return resultadoDoEnvio("skipped", { detail: "ja_tratado" });

  const { data: config } = await db
    .from("imobiliario_configuracoes")
    .select("aviso_imovel_novo_ligado")
    .eq("organization_id", org)
    .maybeSingle();
  if (!(config as { aviso_imovel_novo_ligado: boolean } | null)?.aviso_imovel_novo_ligado) {
    return pular(db, org, aviso.id, "automacao_desligada");
  }

  const imovel = await lerImovel(db, org, aviso.product_id);
  if (imovel === null) return resultadoDoEnvio("error", { detail: "imovel_ilegivel" });
  if (!imovel || imovel.status !== "disponivel") return pular(db, org, aviso.id, "imovel_indisponivel");

  const { data: c } = await db
    .from("contacts")
    .select("id, display_name, phone_number, is_blocked, is_personal, is_anonymized, consent")
    .eq("organization_id", org)
    .eq("id", aviso.contact_id)
    .maybeSingle();
  const contato = c as (ContatoDoAviso & { display_name: string | null }) | null;
  if (!contato) return pular(db, org, aviso.id, "contato_apagado");
  const veto = motivoParaExcluir({
    contactId: contato.id,
    telefone: contato.phone_number,
    bloqueado: contato.is_blocked,
    pessoal: contato.is_personal,
    anonimizado: contato.is_anonymized,
    recusouMarketing: recusouMarketing(contato.consent),
  });
  if (veto) return pular(db, org, aviso.id, veto);

  // O número em que o cliente falou por último com a imobiliária.
  const { data: conversas } = await db
    .from("conversations")
    .select("channel_session_id, last_message_at")
    .eq("organization_id", org)
    .eq("contact_id", contato.id)
    .limit(50);
  const ultima = ((conversas ?? []) as Array<{ channel_session_id: string | null; last_message_at: string | null }>)
    .filter((x) => x.channel_session_id !== null)
    .sort((x, y) => (y.last_message_at ?? "").localeCompare(x.last_message_at ?? ""))[0];
  if (!ultima?.channel_session_id) return pular(db, org, aviso.id, "sem_numero");
  const canalId = ultima.channel_session_id;

  const { data: canal } = await db
    .from("channel_sessions")
    .select("status")
    .eq("organization_id", org)
    .eq("id", canalId)
    .maybeSingle();
  if ((canal as { status: string } | null)?.status !== "WORKING") {
    return resultadoDoEnvio("retry", {
      detail: "numero_fora_do_ar",
      retry_at: new Date(agora.getTime() + ESPERA_DO_NUMERO_FORA_DO_AR_MS).toISOString(),
    });
  }

  const { data: organizacao } = await db.from("organizations").select("timezone").eq("id", org).maybeSingle();
  const fuso = (organizacao as { timezone: string | null } | null)?.timezone ?? null;
  const { data: daHora } = await db
    .from("imoveis_avisos")
    .select("enviado_em")
    .eq("organization_id", org)
    .eq("channel_session_id", canalId)
    .eq("status", "enviado")
    .gt("enviado_em", new Date(agora.getTime() - 60 * 60 * 1000).toISOString());
  const momento = quandoAvisar(
    agora,
    fuso,
    ((daHora ?? []) as Array<{ enviado_em: string }>).map((x) => x.enviado_em),
  );
  if (!momento.pode) return resultadoDoEnvio("retry", { detail: momento.motivo, retry_at: momento.tentarEm.toISOString() });

  const ritmo = await deps.ritmoDoCanal(org, canalId, agora);
  if (!ritmo.pode) return resultadoDoEnvio("retry", { detail: "ritmo_do_numero", retry_at: ritmo.tentarEm.toISOString() });

  // A troca pendente → enviado é a trava: duas rodadas no mesmo aviso, uma manda.
  const { data: reservados, error: erroReserva } = await db
    .from("imoveis_avisos")
    .update({ status: "enviado", enviado_em: agora.toISOString(), channel_session_id: canalId })
    .eq("organization_id", org)
    .eq("id", aviso.id)
    .eq("status", "pendente")
    .select("id");
  if (erroReserva) return resultadoDoEnvio("error", { detail: "reserva_falhou" });
  if (!reservados || (reservados as unknown[]).length === 0) return resultadoDoEnvio("skipped", { detail: "ja_tratado" });

  let desfecho: DesfechoDoEnvio;
  try {
    desfecho = await deps.enviar({
      org,
      contactId: contato.id,
      channelSessionId: canalId,
      texto: mensagemDoAviso({ nome: contato.display_name, imovel }),
      chave: `imovel-novo:${aviso.id}`,
    });
  } catch {
    desfecho = { ok: false, motivo: "envio_falhou" };
  }
  if (!desfecho.ok) {
    await db
      .from("imoveis_avisos")
      .update({ status: "falhou", motivo: desfecho.motivo })
      .eq("organization_id", org)
      .eq("id", aviso.id);
    // Sem telefone nem texto no log: dado pessoal num arquivo que ninguém expurga.
    logger.warn("[imoveis] aviso de imóvel novo não saiu", { organization_id: org, motivo: desfecho.motivo });
    return resultadoDoEnvio("error", { detail: desfecho.motivo });
  }

  await db
    .from("imoveis_avisos")
    .update({ conversation_id: desfecho.conversationId })
    .eq("organization_id", org)
    .eq("id", aviso.id);

  // Com corretor dono, a conversa é dele: atribuir a uma pessoa cala a Lia sem
  // prazo (`fn_conversation_assign` põe `bot_silenced_until = 'infinity'`), e a
  // resposta do cliente vai para ele, que é avisado no WhatsApp.
  if (aviso.corretor_user_id) {
    const { error: erroDono } = await db.rpc("fn_conversation_assign", {
      p_organization_id: org,
      p_conversation_id: desfecho.conversationId,
      p_to_user_id: aviso.corretor_user_id,
      p_reason: "transfer",
    });
    if (erroDono) logger.warn("[imoveis] aviso enviado sem passar a conversa ao corretor", { organization_id: org });
  }

  if (aviso.lead_id) {
    const r = await emitLeadActivity(db, {
      organizationId: org,
      leadId: aviso.lead_id,
      contactId: contato.id,
      type: ATIVIDADE_IMOVEL_NOVO_AVISADO,
      sourceModule: "imobiliario",
      sourceId: aviso.id,
      actor: { type: "webhook_source", id: HANDLER_ENVIO_DO_AVISO },
      reason: `Imóvel novo ${imovel.codigo} avisado pelo WhatsApp`,
      payload: { product_id: imovel.id, codigo: imovel.codigo },
    });
    if (!r.ok) logger.warn("[imoveis] aviso sem linha no histórico", { organization_id: org });
  }
  const { error: erroAuditoria } = await db.from("api_audit_log").insert({
    action: ACAO_AVISO_ENVIADO,
    organization_id: org,
    resource_type: "imoveis_aviso",
    resource_id: aviso.id,
    metadata: { product_id: imovel.id, channel_session_id: canalId, corretor_user_id: aviso.corretor_user_id },
  });
  if (erroAuditoria) logger.warn("[imoveis] aviso sem auditoria", { organization_id: org });

  return resultadoDoEnvio("ok");
}

// ═══ A resposta do cliente ═════════════════════════════════════════════════

export const HANDLER_RESPOSTA_AO_AVISO = "imobiliario.resposta_ao_aviso_de_imovel_novo";
/** O `ref_kind` do aviso na Central: um por aviso de imóvel novo respondido. */
export const REF_DO_AVISO_DE_IMOVEL_NOVO = "imoveis_aviso";

const UM_DIA_MS = 24 * 60 * 60 * 1000;

export interface DepsDaResposta extends DepsDoCasamento {
  carregaCanal(orgId: string, channelSessionId: string): Promise<CanalDoAviso | null>;
  transporte: TransporteDoAviso;
}

function resultadoDaResposta(status: HandlerResult["status"], detail?: string): HandlerResult {
  return { consumer_key: HANDLER_RESPOSTA_AO_AVISO, status, ...(detail ? { detail } : {}) };
}

/**
 * O aviso ao gestor na Central quando ninguém vai responder o cliente. Molde do
 * M07 (`kind: "other"`, sem mexer no CHECK do núcleo). Nunca lança.
 */
async function avisarNaCentral(db: SupabaseClient, org: string, avisoId: string, nome: string, porque: string): Promise<void> {
  const { error } = await db.from("agent_inbox_items").insert({
    organization_id: org,
    kind: "other",
    severity: "warn",
    status: "open",
    ref_kind: REF_DO_AVISO_DE_IMOVEL_NOVO,
    ref_id: avisoId,
    title: `${nome} respondeu ao aviso de imóvel novo e está sem corretor`,
    body: `${porque} Atribua a conversa a alguém da equipe no Inbox.`,
  });
  if (error) logger.error("[imoveis] aviso da resposta não abriu na Central", { organization_id: org });
}

/**
 * O consumidor de `message.received` (ticket M08): a mensagem do cliente que
 * recebeu um aviso de imóvel novo nos últimos 7 dias é a resposta a ele.
 *
 *  - Com corretor dono: a conversa já é dele (o envio a atribuiu, e isso calou
 *    a Lia) — ele recebe no WhatsApp quem respondeu, o imóvel e o link.
 *  - Sem corretor: a Lia atende pelo caminho de sempre; nada a fazer aqui.
 *    Se o cliente já foi passado a um humano (`force_human`, irrevogável), a
 *    Lia não pode responder, e o gestor é avisado na Central.
 *
 * Não intercepta nada: o inbound segue o caminho dele, e este consumidor só
 * marca `respondido_em` e avisa quem precisa saber.
 */
export async function registrarRespostaAoAviso(deps: DepsDaResposta, row: EventRow): Promise<HandlerResult> {
  const db = deps.supabase;
  const org = row.organization_id;
  const contactId = typeof row.payload?.contact_id === "string" ? row.payload.contact_id : null;
  if (!org || !contactId) return resultadoDaResposta("skipped", "sem_contato");
  const agora = deps.clock();

  const { data: recentes, error: erroLeitura } = await db
    .from("imoveis_avisos")
    .select("id, product_id, corretor_user_id, channel_session_id, enviado_em")
    .eq("organization_id", org)
    .eq("contact_id", contactId)
    .eq("status", "enviado")
    .is("respondido_em", null)
    .gt("enviado_em", new Date(agora.getTime() - INTERVALO_ENTRE_AVISOS_DIAS * UM_DIA_MS).toISOString())
    .limit(10);
  if (erroLeitura) return resultadoDaResposta("error", "avisos_ilegiveis");
  const aviso = ((recentes ?? []) as Array<{
    id: string;
    product_id: string;
    corretor_user_id: string | null;
    channel_session_id: string | null;
    enviado_em: string;
  }>).sort((x, y) => y.enviado_em.localeCompare(x.enviado_em))[0];
  if (!aviso) return resultadoDaResposta("skipped", "sem_aviso_recente");

  const { data: marcados } = await db
    .from("imoveis_avisos")
    .update({ respondido_em: agora.toISOString() })
    .eq("organization_id", org)
    .eq("id", aviso.id)
    .is("respondido_em", null)
    .select("id");
  if (!marcados || (marcados as unknown[]).length === 0) return resultadoDaResposta("skipped", "ja_respondido");

  const { data: c } = await db
    .from("contacts")
    .select("display_name, phone_number, force_human")
    .eq("organization_id", org)
    .eq("id", contactId)
    .maybeSingle();
  const contato = c as { display_name: string | null; phone_number: string | null; force_human: boolean } | null;
  const nome = contato?.display_name?.trim() || "Cliente";

  if (!aviso.corretor_user_id) {
    if (!contato?.force_human) return resultadoDaResposta("ok", "lia_atende");
    await avisarNaCentral(db, org, aviso.id, nome, "O cliente já foi passado a um humano, então a Lia não responde.");
    return resultadoDaResposta("ok", "gestor_avisado");
  }

  const imovel = await lerImovel(db, org, aviso.product_id, false);
  const [{ data: membro }, { data: config }] = await Promise.all([
    db
      .from("user_organizations")
      .select("whatsapp_e164")
      .eq("organization_id", org)
      .eq("user_id", aviso.corretor_user_id)
      .maybeSingle(),
    db.from("imobiliario_configuracoes").select("canal_do_resumo_id").eq("organization_id", org).maybeSingle(),
  ]);
  const whatsapp = (membro as { whatsapp_e164: string | null } | null)?.whatsapp_e164 ?? null;
  const canalId = (config as { canal_do_resumo_id: string | null } | null)?.canal_do_resumo_id ?? aviso.channel_session_id;
  const canal = canalId ? await deps.carregaCanal(org, canalId) : null;
  const destino = whatsapp && canal && !canal.archived_at && !canal.desativado
    ? await deps.transporte.resolveDestino(org, canal, whatsapp)
    : null;
  if (!imovel || !canal || !destino) {
    await avisarNaCentral(db, org, aviso.id, nome, "Não deu para avisar o corretor dono pelo WhatsApp.");
    return resultadoDaResposta("ok", "gestor_avisado");
  }

  try {
    await deps.transporte.envia(
      org,
      canal,
      destino,
      respostaAoCorretor({ nome: contato?.display_name ?? null, telefone: contato?.phone_number ?? null, imovel }),
    );
  } catch {
    // Devolve a marca: a próxima rodada tenta de novo, como o resumo do M06.
    await db.from("imoveis_avisos").update({ respondido_em: null }).eq("organization_id", org).eq("id", aviso.id);
    logger.warn("[imoveis] corretor não foi avisado da resposta ao aviso", { organization_id: org });
    return resultadoDaResposta("error", "envio_ao_corretor_falhou");
  }
  return resultadoDaResposta("ok", "corretor_avisado");
}
