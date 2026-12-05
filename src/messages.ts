import { UiSchema } from "@effect/ui"
import { Schema } from "effect"
import {
  GazetteerEntrySchema,
  ThemeSchema,
  ItinerarySchema,
  ModeIdSchema,
  PlaceSchema,
  RideModeSchema,
  RouteSchema,
  StopSchema
} from "./domain/schema.ts"

export const TabSchema = Schema.Literals(["explore", "trip", "routes"])

export const RoleSchema = Schema.Literals(["from", "to", "waypoint"])

export const PinSchema = Schema.Struct({
  lat: Schema.Number,
  lng: Schema.Number,
  label: Schema.String,
  stopId: Schema.NullOr(Schema.String),
  stopName: Schema.NullOr(Schema.String),
  stopMetres: Schema.NullOr(Schema.Number)
})

export type Pin = typeof PinSchema.Type

export const TransitMessage = UiSchema.TaggedEnum({
  LoadedNetwork: {
    stops: Schema.Array(StopSchema),
    routes: Schema.Array(RouteSchema),
    places: Schema.Array(GazetteerEntrySchema)
  },
  FailedLoad: { reason: Schema.String },
  RequestedLoad: {},
  ToggledMode: { mode: RideModeSchema },
  ToggledTheme: {},
  SwitchedTab: { tab: TabSchema },
  ClickedStop: { id: Schema.String },
  SteppedStop: { delta: Schema.Number },
  ChoseRoute: { routeId: Schema.String },
  ShowedMoreRoutes: {},
  RequestedClearSelection: {},
  UpdatedSearch: { value: Schema.String },
  StartedEditing: { role: RoleSchema },
  CancelledEditing: {},
  ChosePlace: { role: RoleSchema, place: PlaceSchema },
  ClearedPlace: { role: RoleSchema },
  RemovedWaypoint: { index: Schema.Number },
  StartedPicking: { role: RoleSchema },
  CancelledPicking: {},
  MovedPin: { lat: Schema.Number, lng: Schema.Number },
  ResolvedPin: {
    lat: Schema.Number,
    lng: Schema.Number,
    label: Schema.String,
    stopId: Schema.NullOr(Schema.String),
    stopName: Schema.NullOr(Schema.String),
    stopMetres: Schema.NullOr(Schema.Number)
  },
  ConfirmedPin: {},
  RequestedPlan: {},
  SucceededPlan: {
    itineraries: Schema.Array(ItinerarySchema),
    notes: Schema.Array(Schema.String)
  },
  FailedPlan: { reason: Schema.String },
  ChoseItinerary: { index: Schema.Number },
  ToggledLegs: { index: Schema.Number },
  RequestedLocate: {},
  SucceededLocate: { lat: Schema.Number, lng: Schema.Number, accuracy: Schema.Number },
  FailedLocate: { message: Schema.String }
})

export { ModeIdSchema, RideModeSchema, ThemeSchema }
