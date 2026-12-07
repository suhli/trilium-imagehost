import { TemporaryFailure } from "../core/models"
export type Status = "waiting" | "uploading" | "backoff" | "done" | "failed" | "cancelled"
export interface Job<I,O> {
  input: I
  status: Status
  progress: number
  attempts: number
  controller: AbortController
  result?: O
  error?: string
}
type Worker<I,O> = (job: Job<I,O>, report: (value: number) => void) => Promise<O>
export class Queue<I,O> {
  jobs: Job<I,O>[] = []
  private active = 0
  private closed = false
  private timers = new Map<Job<I,O>,ReturnType<typeof setTimeout>>()
  private wave = new Set<Job<I,O>>()
  constructor(private work: Worker<I,O>, private changed: () => void, private drained: (out: O[]) => void, public limit = 3, private delay = 700) {}
  add(inputs: I[]) {
    for (const input of inputs) {
      const j: Job<I,O> = {input,status:"waiting",progress:0,attempts:0,controller:new AbortController()}
      this.jobs.push(j)
      this.wave.add(j)
    }
    this.pump()
  }
  pump() {
    if (this.closed) return
    for (const j of this.jobs) {
      if (this.active >= this.limit) break
      if (j.status === "waiting") void this.run(j)
    }
    this.changed()
    if (this.wave.size && !this.active && !this.timers.size && !this.jobs.some(j => j.status==="waiting")) {
      const results = [...this.wave].filter(j => j.status==="done").map(j => j.result!)
      this.wave.clear()
      if (results.length) this.drained(results)
    }
  }
  private async run(j: Job<I,O>) {
    this.active++
    j.status = "uploading"
    j.attempts++
    try {
      j.result = await this.work(j,v => {
        if (j.status !== "uploading" || this.closed) return
        j.progress = Math.max(0,Math.min(1,v))
        this.changed()
      })
      j.status = "done"
      j.progress = 1
    } catch (error) {
      if (j.controller.signal.aborted) j.status = "cancelled"
      else if (error instanceof TemporaryFailure && j.attempts < 3) {
        j.status = "backoff"
        this.timers.set(j,setTimeout(() => {
          this.timers.delete(j)
          j.status = "waiting"
          this.pump()
        },this.delay * 2 ** (j.attempts-1)))
      } else {
        j.status = "failed"
        j.error = error instanceof Error ? error.message : "Upload failed"
      }
    } finally {
      this.active--
      this.pump()
    }
  }
  cancel(j: Job<I,O>) {
    if (!["waiting","uploading","backoff"].includes(j.status)) return
    j.controller.abort()
    clearTimeout(this.timers.get(j))
    this.timers.delete(j)
    if (j.status !== "uploading") j.status = "cancelled"
    this.pump()
  }
  retry(j: Job<I,O>) {
    if (j.status !== "failed" && j.status !== "cancelled") return
    Object.assign(j,{status:"waiting",attempts:0,progress:0,error:undefined,controller:new AbortController()})
    this.wave.add(j)
    this.pump()
  }
  clear() { this.jobs = this.jobs.filter(j => j.status !== "done"); this.changed() }
  dispose() {
    this.closed = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const j of this.jobs) j.controller.abort()
    this.wave.clear()
    this.jobs = []
  }
}
