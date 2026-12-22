/// <reference types="vite/client" />

declare const __APP_VERSION__: string

declare namespace google.maps {
  interface LatLngLiteral {
    lat: number
    lng: number
  }
  interface LatLng {
    lat(): number
    lng(): number
  }
  interface MapMouseEvent {
    latLng: LatLng | null
  }
  interface MapOptions {
    center?: LatLngLiteral
    zoom?: number
    mapTypeId?: string
    tilt?: number
    disableDefaultUI?: boolean
    streetViewControl?: boolean
    mapTypeControl?: boolean
  }
  class Map {
    constructor(mapDiv: HTMLElement, opts?: MapOptions)
    addListener(eventName: string, handler: (e: MapMouseEvent) => void): void
    panTo(latLng: LatLngLiteral): void
    setMapTypeId(mapTypeId: string): void
  }
  class Polygon {
    constructor(opts: {
      paths: LatLngLiteral[]
      strokeColor?: string
      strokeOpacity?: number
      strokeWeight?: number
      fillColor?: string
      fillOpacity?: number
      clickable?: boolean
      map?: Map | null
    })
    addListener(eventName: string, handler: () => void): void
    setMap(map: Map | null): void
  }
  class Polyline {
    constructor(opts: {
      path: LatLngLiteral[]
      strokeColor?: string
      strokeWeight?: number
      map?: Map | null
    })
    setMap(map: Map | null): void
  }
  class Circle {
    constructor(opts: {
      center: LatLngLiteral
      radius: number
      strokeColor?: string
      strokeOpacity?: number
      strokeWeight?: number
      fillColor?: string
      fillOpacity?: number
      clickable?: boolean
      map?: Map | null
    })
    setMap(map: Map | null): void
  }
  class Marker {
    constructor(opts: {
      position: LatLngLiteral
      title?: string
      map?: Map | null
    })
    setMap(map: Map | null): void
  }
}
