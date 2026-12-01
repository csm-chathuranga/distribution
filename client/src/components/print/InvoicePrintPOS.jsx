import { fmtDate } from '../../utils/format';

const W = '76mm';
const receiptFont = '"Courier New", Courier, monospace';

function fmtAmt(val) {
  return parseFloat(val || 0).toFixed(2);
}

function Divider({ dashed }) {
  return (
    <div style={{ borderTop: dashed ? '1px dashed #000' : '1px solid #000', margin: '4px 0' }} />
  );
}

export default function InvoicePrintPOS({ invoice, company }) {
  if (!invoice) return null;

  const extractSizeMl = (name = '') => {
    if (/1\.5\s*[Ll]/i.test(name)) return 1500;
    if (/(?:^|[^0-9.])1\s*[Ll](?![Ll0-9])/i.test(name)) return 1000;
    const m = name.match(/(\d+(?:\.\d+)?)\s*ml/i);
    return m ? parseFloat(m[1]) : 9999;
  };
  const lines = [...(invoice.Lines || [])].sort((a, b) =>
    extractSizeMl(a.Product?.name) - extractSizeMl(b.Product?.name)
  );
  const returns = invoice.Order?.Returns || [];
  const paid    = parseFloat(invoice.paid_amount    || 0);
  const balance = parseFloat(invoice.balance_due    || 0);
  const vat     = parseFloat(invoice.vat_amount     || 0);
  const disc    = parseFloat(invoice.discount_amount || 0);
  const sub     = parseFloat(invoice.subtotal       || 0);
  const total   = parseFloat(invoice.total_amount   || 0);
  const returnDeduction = returns
    .filter(r => r.action === 'DEDUCT')
    .reduce((s, r) => s + parseFloat(r.quantity) * parseFloat(r.unit_price), 0);
  const REASON_LABEL = { EXPIRED: 'Expired', DAMAGED: 'Damaged', WRONG_ITEM: 'Wrong Item', OTHER: 'Other' };

  const typeLabel =
    invoice.invoice_type === 'CREDIT_NOTE' ? 'CREDIT NOTE'
    : invoice.invoice_type === 'PROFORMA'  ? 'PROFORMA INVOICE'
    : 'INVOICE';

  const root = {
    fontFamily: receiptFont,
    fontSize: '14px',
    fontWeight: '400',
    color: '#000',
    background: '#fff',
    width: W,
    padding: '4mm 0',
    margin: '0 auto',
    lineHeight: '1.4',
  };

  const center = { textAlign: 'center' };
  const bold   = { fontWeight: '700' };
  const row    = { display: 'flex', justifyContent: 'space-between' };

  return (
    <div style={root}>

      {/* Principal brand */}
      <div style={{ ...center, fontWeight: '700', fontSize: '18px' }}>MAX BEVERAGES (PVT) LTD</div>
      <div style={{ ...center, fontSize: '12px', marginTop: '1px' }}>640/4, Metro Park, Thunandahena,</div>
      <div style={{ ...center, fontSize: '12px' }}>Korathota, Kaduwela.</div>
      <div style={{ ...center, fontSize: '12px' }}>Tel: +94 112 054 943, +94 770 139 200</div>
      <div style={{ ...center, fontSize: '12px' }}>Fax: +94 112 7772 003</div>
      <div style={{ ...center, fontSize: '12px' }}>Web: maxbeverages.lk</div>
      <div style={{ ...center, fontSize: '12px' }}>E-mail: info@maxbeverages.lk</div>

      <Divider dashed />

      <div style={{ ...center, ...bold, fontSize: '14px' }}>
        {company?.name || 'Rathnayaka Distribution'}
      </div>
      {company?.address && (
        <div style={{ ...center, fontSize: '12px' }}>{company.address}</div>
      )}
      {company?.phone && (
        <div style={{ ...center, fontSize: '12px' }}>Tel: {company.phone}</div>
      )}

      <Divider />

      {/* Document type + number */}
      <div style={{ ...center, ...bold, fontSize: '15px' }}>{typeLabel} {invoice.invoice_number}</div>

      <Divider dashed />

      {/* Customer */}
      <div style={row}>
        <span style={{ fontSize: '14px', fontWeight: '700' }}>Customer:</span>
        <span style={{ fontSize: '14px', fontWeight: '700' }}>{invoice.Customer?.name || '—'}</span>
      </div>
      {invoice.Customer?.code && (
        <div style={row}>
          <span style={{ fontSize: '14px', fontWeight: '700' }}>Code:</span>
          <span style={{ fontSize: '14px', fontWeight: '700' }}>{invoice.Customer.code}</span>
        </div>
      )}
      <div style={row}>
        <span style={{ fontSize: '14px', fontWeight: '700' }}>Date:</span>
        <span style={{ fontSize: '14px', fontWeight: '700' }}>{fmtDate(invoice.invoice_date)}</span>
      </div>
      {invoice.Order?.created_at && (
        <div style={row}>
          <span style={{ fontSize: '14px', fontWeight: '700' }}>Time:</span>
          <span style={{ fontSize: '14px', fontWeight: '700' }}>
            {new Date(invoice.Order.created_at).toLocaleTimeString('en-LK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Colombo' })}
          </span>
        </div>
      )}
      {invoice.due_date && (
        <div style={row}>
          <span style={{ fontSize: '14px', fontWeight: '700' }}>Due:</span>
          <span style={{ fontSize: '14px', fontWeight: '700' }}>{fmtDate(invoice.due_date)}</span>
        </div>
      )}

      <Divider dashed />

      {/* Items header */}
      <div style={{ display: 'flex', fontSize: '13px' }}>
        <span style={{ flex: 1, ...bold }}>ITEM</span>
        <span style={{ width: '65px', textAlign: 'right', ...bold }}>QTY</span>
        <span style={{ width: '85px', textAlign: 'right', ...bold }}>PRICE</span>
        <span style={{ width: '90px', textAlign: 'right', ...bold }}>TOTAL</span>
      </div>

      <Divider />

      {/* Line items */}
      {lines.map((line, i) => {
        const freeQty = line.free_quantity ? parseInt(line.free_quantity) : 0;
        return (
          <div key={line.id || i} style={{ marginBottom: '5px' }}>
            <div style={{ fontSize: '14px', ...bold }}>
              {line.Product?.name || `Product #${line.product_id}`}
            </div>

            {(parseFloat(line.discount_rate || 0) > 0 || freeQty > 0) && (
              <div style={{ fontSize: '13px' }}>
                {parseFloat(line.discount_rate || 0) > 0 && <span style={{ color: '#c00' }}>{`Disc ${line.discount_rate}%`}</span>}
                {freeQty > 0 && <span style={{ fontSize: '14px', fontWeight: '700', color: '#000' }}>{` +${freeQty} free`}</span>}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <span style={{ width: '65px', textAlign: 'right' }}>{parseInt(line.quantity)}</span>
              <span style={{ width: '85px', textAlign: 'right' }}>{fmtAmt(line.unit_price)}</span>
              <span style={{ width: '90px', textAlign: 'right', ...bold }}>{fmtAmt(line.line_total)}</span>
            </div>
          </div>
        );
      })}

      {/* Returns & Collections */}
      {returns.length > 0 && (
        <>
          <Divider dashed />
          <div style={{ ...bold, fontSize: '15px', marginBottom: '4px' }}>RETURNS / COLLECTIONS</div>
          {returns.map((r, i) => (
            <div key={r.id || i} style={{ marginBottom: '3px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ flex: 1 }}>{r.Product?.name || `Product #${r.product_id}`}</span>
                <span style={{ width: '42px', textAlign: 'right' }}>{parseInt(r.quantity)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '16px', color: '#555' }}>
                <span>{REASON_LABEL[r.reason] || r.reason} · {r.action === 'REPLACE' ? 'Replaced' : 'Deducted'}</span>
                {r.action === 'DEDUCT' && (
                  <span style={{ color: '#c00', ...bold }}>− {fmtAmt(parseFloat(r.quantity) * parseFloat(r.unit_price))}</span>
                )}
              </div>
            </div>
          ))}
          {returnDeduction > 0 && (
            <div style={{ ...row, color: '#c00', ...bold, marginTop: '4px' }}>
              <span>Return Deduction</span>
              <span>− {fmtAmt(returnDeduction)}</span>
            </div>
          )}
        </>
      )}

      <Divider />

      {/* Totals */}
      <div style={row}>
        <span>Subtotal</span>
        <span>{fmtAmt(sub)}</span>
      </div>
      {disc > 0 && (
        <div style={row}>
          <span>Discount</span>
          <span>-{fmtAmt(disc)}</span>
        </div>
      )}
      {vat > 0 && (
        <div style={row}>
          <span>VAT</span>
          <span>{fmtAmt(vat)}</span>
        </div>
      )}

      <Divider />

      <div style={{ ...row, ...bold, fontSize: '16px' }}>
        <span>TOTAL</span>
        <span>LKR {fmtAmt(total)}</span>
      </div>

      {paid > 0 && (
        <div style={row}>
          <span>Paid</span>
          <span>{fmtAmt(paid)}</span>
        </div>
      )}
      {balance > 0 && (
        <>
          <Divider />
          <div style={{ ...row, ...bold, fontSize: '16px' }}>
            <span>BALANCE DUE</span>
            <span>LKR {fmtAmt(balance)}</span>
          </div>
        </>
      )}

      {/* Notes */}
      {invoice.notes && (
        <>
          <Divider dashed />
          <div style={{ fontSize: '13px' }}>Note: {invoice.notes}</div>
        </>
      )}

      <Divider dashed />

      {/* Signature */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: '12px', fontSize: '13px' }}>
        <div style={{ textAlign: 'center', width: '45%' }}>
          {invoice.SalesRep?.name && (
            <div style={{ fontWeight: '700', marginBottom: '2px' }}>{invoice.SalesRep.name}</div>
          )}
          <div style={{ borderTop: '1px solid #000', paddingTop: '3px' }}>Prepared By</div>
        </div>
        <div style={{ textAlign: 'center', width: '45%' }}>
          <div style={{ borderTop: '1px solid #000', paddingTop: '3px' }}>Received By</div>
        </div>
      </div>

      {/* Footer */}
      <div style={{ ...center, fontSize: '12px', color: '#333', marginTop: '8px' }}>
        {new Date().toLocaleString('en-LK')}
      </div>
      <div style={{ ...center, fontSize: '12px', color: '#333' }}>
        Computer generated document
      </div>

    </div>
  );
}
