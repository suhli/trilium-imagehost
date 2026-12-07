import type { Bridge, Actions } from "../core/bridge"
declare const api: {
  $container: { 0: HTMLElement }
  runAsyncOnBackendWithManualTransactionHandling(fn: Function,args: unknown[]): Promise<unknown>
}
// Trilium injects this child code note into the serialized callback's scope.
declare const ImageHostService: { dispatch: Bridge }
export const call: Bridge = async <K extends keyof Actions>(action: K,payload: Actions[K][0]) =>
  await api.runAsyncOnBackendWithManualTransactionHandling(
    async (request: {action: K; payload: Actions[K][0]}) => await ImageHostService.dispatch(request.action,request.payload),
    [{action,payload}]
  ) as Actions[K][1]
export const container = () => api.$container[0]
