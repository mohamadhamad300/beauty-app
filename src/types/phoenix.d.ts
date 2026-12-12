declare module 'phoenix' {
  interface Push {
    receive(event: string, callback: (resp: any) => void): Push;
  }

  export class Channel {
    on(event: string, callback: (payload: any) => void): void;
    join(timeout?: number): Push;
    push(event: string, payload?: any, timeout?: number): Push;
    leave(timeout?: number): Push;
  }

  export class Socket {
    constructor(endPoint: string, opts?: { [key: string]: any });
    connect(): void;
    disconnect(): void;
    onOpen(callback: () => void): void;
    onClose(callback: (event: any) => void): void;
    onError(callback: (error: any) => void): void;
    channel(topic: string, params?: { [key: string]: any }): Channel;
  }
}
