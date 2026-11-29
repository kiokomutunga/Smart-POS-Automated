import { Injectable } from "@nestjs/common";
import { documentSequences, DEFAULT_SEQUENCES, type Tx } from "@kyapta/db";
import { sql } from "drizzle-orm";

/**
 * Server-issued document numbers (invoices, credit notes, POs, GRNs).
 * Gap-free per tenant + scope + type: the number is taken inside the caller's
 * transaction, so a rollback hands it back. Offline POS receipts use
 * per-terminal number blocks instead (Sprint 4, spec section 13).
 */
@Injectable()
export class NumberingService {
  async next(tx: Tx, scope: string, docType: string): Promise<string> {
    const res = await tx.execute(sql`select next_document_number(${scope}, ${docType}) as n`);
    return (res.rows[0] as { n: string }).n;
  }

  /** Create the default sequences for a new branch. */
  async createForScope(tx: Tx, tenantId: string, scope: string): Promise<void> {
    await tx.insert(documentSequences).values(
      DEFAULT_SEQUENCES.map((s) => ({ tenantId, scope, docType: s.docType, prefix: `${scope}-${s.prefix}` })),
    );
  }
}
