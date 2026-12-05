import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { TransitMap } from "./TransitMap.ts"
import "./styles.css"

const container = document.getElementById("app")

if (container === null) {
  throw new Error("Missing #app element")
}

const Main = BrowserHost.mount(TransitMap, {}, container)

Layer.launch(Main).pipe(Effect.runFork)
