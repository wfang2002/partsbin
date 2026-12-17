import type { Purchase } from '../domain/types'
import { Card } from './kit'

export function OrderDetails({ order: o }: { order: Purchase }) {
  const price = [
    o.unitPrice && `${o.unitPrice} each`,
    o.total && `${o.total} total`,
    o.currency,
  ].filter(Boolean).join(' · ')
  return (
    <div className="min-w-0 space-y-1 text-sm break-words">
      <p className="font-semibold">
        {[o.mpn, o.distributorPn].filter(Boolean).join(' · ')}
        {o.qty !== undefined && <span className="ml-2 text-accent">Qty {o.qty}</span>}
      </p>
      <p>{[o.supplier, o.orderNumber && `Order #${o.orderNumber}`, o.orderDate].filter(Boolean).join(' · ')}</p>
      <p className="text-muted">{[o.manufacturer, o.description, o.package].filter(Boolean).join(' · ')}</p>
      {price && <p>{price}</p>}
      {o.reference && <p>Reference: {o.reference}</p>}
      <p className="text-xs text-muted">{o.fileName}</p>
    </div>
  )
}

export function PendingOrder({ order }: { order: Purchase }) {
  return (
    <Card className="space-y-1 p-3">
      <p className="text-xs font-medium text-accent">Pending intake</p>
      <OrderDetails order={order} />
    </Card>
  )
}
