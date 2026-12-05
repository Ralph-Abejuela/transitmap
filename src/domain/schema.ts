import { Schema } from "effect"

export const RideModeSchema = Schema.Literals(["rail", "bus", "jeepney", "ferry"])

export const ModeIdSchema = Schema.Literals(["rail", "bus", "jeepney", "ferry", "walk"])

export const ThemeSchema = Schema.Literals(["light", "dark"])

export type Theme = typeof ThemeSchema.Type

export const PlaceKindSchema = Schema.Literals(["district", "station", "landmark"])

export const PointSchema = Schema.Tuple([Schema.Number, Schema.Number])

export const FactSchema = Schema.Struct({
  label: Schema.String,
  value: Schema.String
})

export const StopSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  modes: Schema.Array(RideModeSchema),
  facts: Schema.Array(FactSchema)
})

export const RouteSchema = Schema.Struct({
  id: Schema.String,
  mode: RideModeSchema,
  name: Schema.String,
  ref: Schema.NullOr(Schema.String),
  operator: Schema.NullOr(Schema.String),
  colour: Schema.String,
  bidirectional: Schema.Boolean,
  path: Schema.Array(PointSchema),
  stops: Schema.Array(
    Schema.Struct({ stopId: Schema.String, at: Schema.Number })
  )
})

export const GazetteerEntrySchema = Schema.Struct({
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  kind: PlaceKindSchema
})

export const PlaceSchema = Schema.Struct({
  label: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  stopId: Schema.NullOr(Schema.String)
})

export const LegSchema = Schema.Struct({
  mode: ModeIdSchema,
  routeId: Schema.NullOr(Schema.String),
  name: Schema.String,
  from: PlaceSchema,
  to: PlaceSchema,
  path: Schema.Array(PointSchema),
  metres: Schema.Number,
  seconds: Schema.Number
})

export const ItinerarySchema = Schema.Struct({
  legs: Schema.Array(LegSchema),
  metres: Schema.Number,
  seconds: Schema.Number,
  boardings: Schema.Number
})

export const GazetteerFileSchema = Schema.Struct({
  places: Schema.Array(GazetteerEntrySchema)
})
