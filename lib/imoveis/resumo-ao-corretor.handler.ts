import type { EventHandler } from "@/lib/event-log/dispatcher";
import { createSupabaseAvisoDb } from "@/lib/escalacao/aviso-ao-suporte";
import { criarTransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte.handler";
import { EVENTO_RESUMO_AO_CORRETOR } from "@/lib/mcp/tools/encaminhamento";
import { createAdminClient } from "@/lib/supabase/admin";

import { enviarResumoAoCorretor, HANDLER_RESUMO_AO_CORRETOR } from "./resumo-ao-corretor";

/**
 * O resumo ao corretor (M06) no dreno do `event_log`. Sai para fora (WhatsApp),
 * então numa organização parada ele é pulado — e não volta na reativação, como
 * todo aviso.
 */
export const resumoAoCorretorHandler: EventHandler = {
  key: HANDLER_RESUMO_AO_CORRETOR,
  events: [EVENTO_RESUMO_AO_CORRETOR],
  naOrgParada: "pula",
  async handle(row) {
    try {
      const admin = createAdminClient();
      return await enviarResumoAoCorretor(
        {
          supabase: admin,
          carregaCanal: createSupabaseAvisoDb(admin).carregaCanal,
          transporte: await criarTransporteDoAviso(admin),
          clock: () => new Date(),
        },
        row,
      );
    } catch {
      // Sem telefone, corpo ou detalhe de provedor nos logs do evento.
      return { consumer_key: HANDLER_RESUMO_AO_CORRETOR, status: "error", detail: "resumo_falha_persistencia" };
    }
  },
};
