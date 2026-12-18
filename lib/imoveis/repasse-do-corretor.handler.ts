import type { EventHandler } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

import { conferirPrazoDoOk, HANDLER_PRAZO_DO_OK } from "./repasse-do-corretor";
import { EVENTO_PRAZO_DO_OK } from "./resumo-ao-corretor";

/**
 * O repasse sem o "ok" do corretor (M07) no dreno do `event_log`. Numa
 * organização parada ele é pulado: ninguém está atendendo, e passar a conversa
 * de mão em mão enquanto a empresa está suspensa só geraria avisos.
 */
export const repasseDoCorretorHandler: EventHandler = {
  key: HANDLER_PRAZO_DO_OK,
  events: [EVENTO_PRAZO_DO_OK],
  naOrgParada: "pula",
  async handle(row) {
    try {
      return await conferirPrazoDoOk({ supabase: createAdminClient(), clock: () => new Date() }, row);
    } catch {
      return { consumer_key: HANDLER_PRAZO_DO_OK, status: "error", detail: "repasse_falha_persistencia" };
    }
  },
};
