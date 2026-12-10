export interface TunnelClientParameters {
  address: string;
  mtu: number;
}

export interface TunnelInfo {
  clientParameters: TunnelClientParameters;
  serverAddress: string;
  serverRSDPort?: number;
}
