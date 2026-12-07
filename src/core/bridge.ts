import type { Asset, Config, Instance, Page, Picture, Settings, UsageMetric } from "./models"
export interface InstanceInput { id: string; name: string; providerId: string; config: Config; secrets?: Config; revision: number }
export interface Query { search: string; instance: string; oldest: boolean; offset: number }
export interface Actions {
  state: [null, { instances: Instance[]; settings: Settings }]
  settings: [Settings, Settings]
  saveInstance: [InstanceInput, Instance]
  archive: [{ id: string; revision: number }, void]
  credential: [string, boolean]
  test: [string, void]
  sign: [{ instanceId: string; id: string }, unknown]
  remember: [Picture, Picture]
  duplicate: [{ instanceId: string; hash: string; recipe: string }, Picture | null]
  history: [Query, { items: Picture[]; total: number }]
  forget: [string, void]
  remove: [string, void]
  list: [{ instanceId: string; cursor?: string }, Page<Asset>]
  usage: [string, UsageMetric[]]
}
export type Bridge = <K extends keyof Actions>(action: K, payload: Actions[K][0]) => Promise<Actions[K][1]>
