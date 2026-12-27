import type { InboxItem } from './inbox'

/** SHA-256 (hex) of a JPEG held in the blob store. */
export type BlobRef = string

export type LocationKind = 'room' | 'rack' | 'shelf' | 'box' | 'compartment'

export const LOCATION_KINDS: LocationKind[] = [
  'room',
  'rack',
  'shelf',
  'box',
  'compartment',
]

export interface Location {
  id: string
  /** null for a top-level location. */
  parentId: string | null
  name: string
  kind: LocationKind
  photoBlob?: BlobRef
  note?: string
}

export type PartSource = 'digikey' | 'mouser' | 'lcsc' | 'octopart' | 'ai' | 'manual'

export interface Part {
  id: string
  mpn?: string
  manufacturer?: string
  category?: string
  description?: string
  specs: Record<string, string>
  datasheetUrl?: string
  sources?: string[]
  imageBlob?: BlobRef
  /** User-selected close-up, independent of the catalog image and original bag. */
  thumbnailBlob?: BlobRef
  /** Identifies the original bag photo replaced by this crop in AI Search. */
  thumbnailSourceHash?: string
  tags: string[]
  ocrText?: string
  source?: PartSource
}

export type QtyApprox = 'few' | 'some' | 'many'

/** One bag (or reel, tube, loose pile) of a part sitting in one location. */
export interface Stock {
  id: string
  partId: string
  locationId: string
  qty?: number
  qtyApprox?: QtyApprox
  labelPhotoBlob?: BlobRef
  bagPhotoBlobs?: BlobRef[]
  closeUpPhotoBlobs?: BlobRef[]
  /** Presentation metadata only. The photo fields above own the blobs. */
  photoOrder?: string[]
  coverPhotoHash?: string
  /** Milliseconds since the epoch. */
  lastSeenAt: number
}

export interface BomLine {
  supplierPn?: string
  valueAndPackage?: string
  partId?: string
  /** Part number, or "value footprint" when the BOM has no part number. */
  mpn: string
  qty: number
  /** Reference designators, e.g. "R1, R2". */
  refs?: string
}

export interface Project {
  id: string
  name: string
  note?: string
  locationIds: string[]
  bom: BomLine[]
}

export interface OrderLine {
  mpn?: string
  qty?: number
  description?: string
  manufacturer?: string
  distributorPn?: string
  package?: string
  orderNumber?: string
  orderDate?: string
  supplier?: string
  unitPrice?: string
  total?: string
  currency?: string
  reference?: string
}

export interface Purchase extends OrderLine {
  id: string
  fileName: string
  fileId?: string
  lineIndex?: number
  importedAt?: number
  partId?: string
}

export interface TableTypes {
  locations: Location
  parts: Part
  stock: Stock
  projects: Project
  orderFiles: { id: string; csv: string }
  orders: Purchase
  inbox: InboxItem
}

export type TableName = keyof TableTypes

export const TABLE_NAMES: TableName[] = [
  'locations',
  'parts',
  'stock',
  'projects',
  'orders',
  'orderFiles',
  'inbox',
]

/** Fields that hold a BlobRef, per table. */
export const BLOB_FIELDS: Record<TableName, string[]> = {
  locations: ['photoBlob'],
  parts: ['imageBlob', 'thumbnailBlob'],
  stock: ['labelPhotoBlob', 'bagPhotoBlobs', 'closeUpPhotoBlobs'],
  projects: [],
  orders: [],
  orderFiles: [],
  inbox: ['photoHash'],
}
