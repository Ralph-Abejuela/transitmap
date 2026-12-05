import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { RailMap } from "./RailMap.ts"
import "./styles.css"

const container = document.getElementById("app")

if (container === null) {
  throw new Error("Missing #app element")
}

const Main = BrowserHost.mount(RailMap, {}, container)

Layer.launch(Main).pipe(Effect.runFork)
