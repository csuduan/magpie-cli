/** magpie 网关（服务端）辅助：可达性探测与模型列表（OpenAI 兼容 /v1/models）。 */
export interface GatewayProbe {
    reachable: boolean;
    httpStatus?: number;
    detail?: string;
}
export declare function probeGateway(server: string, key: string, timeoutMs?: number): Promise<GatewayProbe>;
export interface ModelList {
    models: string[];
    detail?: string;
}
export declare function listGatewayModels(server: string, key: string, timeoutMs?: number): Promise<ModelList>;
