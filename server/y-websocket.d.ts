declare module 'y-websocket/bin/utils' {
  import { WebSocket } from 'ws';
  import { IncomingMessage } from 'http';
  import * as Y from 'yjs';

  export interface WSSharedDoc extends Y.Doc {
    /** Live connections by their controlled awareness client ids. */
    conns: Map<unknown, Set<number>>;
  }

  export function setupWSConnection(
    ws: WebSocket,
    req: IncomingMessage,
    options: {
      docName?: string;
    }
  ): void;

  export function getYDoc(docname: string, gc?: boolean): WSSharedDoc;

  /**
   * The process-wide room registry. With no persistence layer configured
   * (this server never calls setPersistence) y-websocket never evicts an idle
   * doc, so the server sweeps zero-connection entries itself to bound memory.
   */
  export const docs: Map<string, WSSharedDoc>;
}
