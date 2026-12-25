const pageContent = document.getElementById('page-content');
const modalRoot = document.getElementById('modal-root');
const toast = document.getElementById('toast');
const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
let currentPage = 'overview';
let toastTimer;
let invoiceSearchRequest = 0;

document.getElementById('today-label').textContent = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', year: 'numeric'
}).format(new Date());

document.querySelectorAll('.nav-link').forEach(button => {
  button.addEventListener('click', () => {
    currentPage = button.dataset.page;
    document.querySelectorAll('.nav-link').forEach(link => link.classList.toggle('active', link === button));
    document.getElementById('breadcrumb-current').textContent =
      currentPage === 'overview' ? 'Overview' : currentPage[0].toUpperCase() + currentPage.slice(1);
    renderPage();
  });
});

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Something went wrong');
  return payload;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function fmt(cents) {
  return money.format((Number(cents) || 0) / 100);
}

function localDateValue(value = new Date()) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
}

function statusLabel(invoice) {
  if (invoice.status === 'unpaid' && invoice.due_date < localDateValue()) return 'overdue';
  return invoice.status;
}

function statusBadge(invoice) {
  const value = statusLabel(invoice);
  return `<span class="status ${value}">${value}</span>`;
}

function dateLabel(value) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    .format(new Date(`${value}T00:00:00`));
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function pageHeading(title, subtitle, action) {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div>${action || ''}</div>`;
}

function createButton(label, action = 'new-invoice') {
  return `<button class="primary-button" data-action="${action}"><span class="button-plus">+</span>${label}</button>`;
}

function invoiceRows(invoices) {
  if (!invoices.length) return `<tr><td colspan="5"><div class="table-empty"><strong>No invoices yet</strong>Create an invoice to start tracking your billing.</div></td></tr>`;
  return invoices.map(invoice => `
    <tr>
      <td><button class="link-button" data-invoice="${invoice.id}">${escapeHtml(invoice.invoice_number)}</button></td>
      <td><div class="customer-cell"><span class="customer-avatar">${escapeHtml(initials(invoice.customer_name || ''))}</span><span>${escapeHtml(invoice.customer_name || '')}</span></div></td>
      <td>${dateLabel(invoice.issue_date)}</td>
      <td class="amount">${fmt(invoice.total_cents)}</td>
      <td>${statusBadge(invoice)}</td>
    </tr>`).join('');
}

function invoiceTable(invoices, options = {}) {
  const heading = options.heading || 'Recent invoices';
  const tools = options.tools ? `
    <div class="table-actions">
      <input class="search-input" id="invoice-search" type="search" placeholder="Search invoices..." aria-label="Search invoices" value="${escapeHtml(options.search || '')}">
      <select class="filter-select" id="invoice-filter" aria-label="Filter by status">
        <option value="all" ${options.status === 'all' ? 'selected' : ''}>All status</option>
        <option value="unpaid" ${options.status === 'unpaid' ? 'selected' : ''}>Unpaid</option>
        <option value="paid" ${options.status === 'paid' ? 'selected' : ''}>Paid</option>
        <option value="void" ${options.status === 'void' ? 'selected' : ''}>Void</option>
      </select>
    </div>` : `<button class="text-button" data-page-link="invoices">View all invoices →</button>`;
  return `<section class="table-card">
    <div class="section-head"><div><h2>${heading}</h2><p>${options.tools ? 'Find and manage your billing records' : 'Keep an eye on your latest billing activity'}</p></div>${tools}</div>
    <div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Issue date</th><th>Amount</th><th>Status</th></tr></thead><tbody>${invoiceRows(invoices)}</tbody></table></div>
  </section>`;
}

async function renderPage() {
  pageContent.innerHTML = '<div class="loading">Loading your billing data…</div>';
  try {
    if (currentPage === 'overview') await renderOverview();
    else if (currentPage === 'invoices') await renderInvoices();
    else await renderCustomers();
  } catch (error) {
    pageContent.innerHTML = `<div class="table-card table-empty"><strong>Couldn't load billing data</strong>${escapeHtml(error.message)}<br><br><button class="secondary-button" data-action="reload">Try again</button></div>`;
  }
}

async function renderOverview() {
  const data = await api('/api/dashboard');
  pageContent.innerHTML = `
    ${pageHeading('Good day 👋', 'Here’s what’s happening with your business today.', createButton('Create invoice'))}
    <section class="stats-grid">
      <article class="stat-card"><div class="stat-top"><span>Total collected</span><span class="stat-icon green">↗</span></div><div class="stat-value">${fmt(data.paid_cents)}</div><div class="stat-foot"><span class="positive">Paid invoices</span> · all time</div></article>
      <article class="stat-card"><div class="stat-top"><span>Outstanding</span><span class="stat-icon orange">◷</span></div><div class="stat-value">${fmt(data.outstanding_cents)}</div><div class="stat-foot">Across unpaid invoices</div></article>
      <article class="stat-card"><div class="stat-top"><span>Overdue invoices</span><span class="stat-icon">!</span></div><div class="stat-value">${data.overdue_count}</div><div class="stat-foot">Past their due date</div></article>
      <article class="stat-card"><div class="stat-top"><span>Customers</span><span class="stat-icon blue">♙</span></div><div class="stat-value">${data.customer_count}</div><div class="stat-foot">${data.invoice_count} invoices created</div></article>
    </section>
    ${invoiceTable(data.recent)}`;
  bindCommonActions();
}

async function renderInvoices(search = '', status = 'all') {
  const query = new URLSearchParams({ search, status });
  const invoices = await api(`/api/invoices?${query}`);
  pageContent.innerHTML = `${pageHeading('Invoices', 'Create, track, and manage your customer invoices.', createButton('Create invoice'))}
    ${invoiceTable(invoices, { tools: true, search, status, heading: `All invoices <span style="color:#9a9eaa;font:500 10px 'Segoe UI',Arial,sans-serif">(${invoices.length})</span>` })}`;
  document.getElementById('invoice-search').addEventListener('input', debounce(event => {
    refreshInvoiceRows(event.target.value, document.getElementById('invoice-filter').value);
  }, 250));
  document.getElementById('invoice-filter').addEventListener('change', event => {
    refreshInvoiceRows(document.getElementById('invoice-search').value, event.target.value);
  });
  bindCommonActions();
}

async function refreshInvoiceRows(search, status) {
  const requestId = ++invoiceSearchRequest;
  try {
    const query = new URLSearchParams({ search, status });
    const invoices = await api(`/api/invoices?${query}`);
    const body = pageContent.querySelector('tbody');
    if (!body || currentPage !== 'invoices' || requestId !== invoiceSearchRequest) return;
    body.innerHTML = invoiceRows(invoices);
    const heading = pageContent.querySelector('.section-head h2');
    heading.innerHTML = `All invoices <span style="color:#9a9eaa;font:500 10px 'Segoe UI',Arial,sans-serif">(${invoices.length})</span>`;
    bindInvoiceLinks(body);
  } catch (error) {
    showToast(error.message);
  }
}

async function renderCustomers() {
  const customers = await api('/api/customers');
  const cards = customers.length ? customers.map((customer, index) => `
    <article class="customer-card">
      <div class="customer-card-head"><span class="customer-avatar c${index % 5 + 1}">${escapeHtml(initials(customer.name))}</span><div><h3>${escapeHtml(customer.name)}</h3><p class="email">${escapeHtml(customer.email || 'No email added')}</p></div></div>
      ${customer.phone ? `<p class="email">${escapeHtml(customer.phone)}</p>` : ''}
      <div class="customer-meta"><span>Invoices</span><strong>${customer.invoice_count}</strong></div>
    </article>`).join('') : `<div class="table-card table-empty"><strong>No customers yet</strong>Add a customer before creating your first invoice.</div>`;
  pageContent.innerHTML = `${pageHeading('Customers', 'Your customer list and billing relationships.', createButton('Add customer', 'new-customer'))}<section class="customer-grid">${cards}</section>`;
  bindCommonActions();
}

function bindCommonActions() {
  pageContent.querySelectorAll('[data-action="new-invoice"]').forEach(button => button.addEventListener('click', openInvoiceModal));
  pageContent.querySelectorAll('[data-action="new-customer"]').forEach(button => button.addEventListener('click', openCustomerModal));
  pageContent.querySelectorAll('[data-action="reload"]').forEach(button => button.addEventListener('click', renderPage));
  pageContent.querySelectorAll('[data-page-link]').forEach(button => button.addEventListener('click', () => {
    currentPage = button.dataset.pageLink;
    document.querySelector(`[data-page="${currentPage}"]`).click();
  }));
  bindInvoiceLinks(pageContent);
}

function bindInvoiceLinks(root) {
  root.querySelectorAll('[data-invoice]').forEach(button => button.addEventListener('click', () => openInvoiceDetail(button.dataset.invoice)));
}

function debounce(fn, delay) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); };
}

function closeModal() {
  modalRoot.innerHTML = '';
  document.removeEventListener('keydown', onEscape);
}

function onEscape(event) {
  if (event.key === 'Escape') closeModal();
}

function showModal(title, subtitle, content, wide = false) {
  modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
    <div class="modal-head"><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div><button class="close-button" data-close aria-label="Close">&times;</button></div>
    <div class="modal-body">${content}</div></section></div>`;
  modalRoot.querySelector('[data-close]').addEventListener('click', closeModal);
  modalRoot.querySelector('.modal-backdrop').addEventListener('click', event => {
    if (event.target.classList.contains('modal-backdrop')) closeModal();
  });
  document.addEventListener('keydown', onEscape);
}

async function openCustomerModal() {
  showModal('Add a customer', 'Customer details are saved to your billing database.', `
    <form id="customer-form">
      <div class="form-grid">
        <div class="field full"><label for="customer-name">Customer name *</label><input id="customer-name" name="name" required maxlength="160" placeholder="e.g. Northstar Studio"></div>
        <div class="field"><label for="customer-email">Email</label><input id="customer-email" name="email" type="email" maxlength="254" placeholder="alex@company.com"></div>
        <div class="field"><label for="customer-phone">Phone</label><input id="customer-phone" name="phone" maxlength="40" placeholder="+1 (555) 000-0000"></div>
        <div class="field full"><label for="customer-address">Billing address</label><textarea id="customer-address" name="address" maxlength="500" placeholder="Street, city, postal code"></textarea></div>
      </div>
      <p class="error-message" id="form-error" hidden></p>
      <div class="modal-actions"><button type="button" class="secondary-button" data-close>Cancel</button><button class="primary-button" type="submit">Save customer</button></div>
    </form>`);
  modalRoot.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', closeModal));
  modalRoot.querySelector('#customer-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    try {
      await api('/api/customers', { method: 'POST', body: JSON.stringify(payload) });
      closeModal();
      showToast('Customer added');
      renderPage();
    } catch (error) {
      const message = modalRoot.querySelector('#form-error');
      message.textContent = error.message;
      message.hidden = false;
    }
  });
}

async function openInvoiceModal() {
  let customers;
  try {
    customers = await api('/api/customers');
  } catch (error) {
    showToast(error.message);
    return;
  }
  if (!customers.length) {
    showToast('Add a customer before creating an invoice');
    currentPage = 'customers';
    document.querySelector('[data-page="customers"]').click();
    setTimeout(openCustomerModal, 100);
    return;
  }
  const today = localDateValue();
  const due = new Date();
  due.setDate(due.getDate() + 30);
  const dueValue = localDateValue(due);
  showModal('Create an invoice', 'Fill in the details below to prepare a new invoice.', `
    <form id="invoice-form">
      <div class="form-grid">
        <div class="field"><label for="invoice-customer">Customer *</label><select id="invoice-customer" name="customer_id" required>${customers.map(customer => `<option value="${customer.id}">${escapeHtml(customer.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="invoice-tax">Tax rate (%)</label><input id="invoice-tax" name="tax_rate" type="number" min="0" max="100" step="0.01" value="0"></div>
        <div class="field"><label for="invoice-issue">Issue date *</label><input id="invoice-issue" name="issue_date" type="date" value="${today}" required></div>
        <div class="field"><label for="invoice-due">Due date *</label><input id="invoice-due" name="due_date" type="date" value="${dueValue}" required></div>
      </div>
      <div class="items-head"><span>Invoice items</span><button type="button" class="text-button" id="add-item">+ Add line</button></div>
      <div id="line-items"></div>
      <div class="invoice-total">
        <div><span>Subtotal</span><strong id="preview-subtotal">$0.00</strong></div>
        <div><span>Tax</span><strong id="preview-tax">$0.00</strong></div>
        <div class="grand-total"><span>Total</span><strong id="preview-total">$0.00</strong></div>
      </div>
      <div class="field"><label for="invoice-notes">Notes (optional)</label><textarea id="invoice-notes" name="notes" maxlength="2000" placeholder="Payment instructions or a note for your customer"></textarea></div>
      <p class="error-message" id="form-error" hidden></p>
      <div class="modal-actions"><button type="button" class="secondary-button" data-close>Cancel</button><button class="primary-button" type="submit">Create invoice</button></div>
    </form>`, true);
  modalRoot.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', closeModal));
  const lineContainer = modalRoot.querySelector('#line-items');
  const addLine = (description = '', quantity = 1, unitPrice = '') => {
    const line = document.createElement('div');
    line.className = 'line-item';
    line.innerHTML = `<input aria-label="Item description" class="item-description" maxlength="200" placeholder="Description" value="${escapeHtml(description)}" required>
      <input aria-label="Quantity" class="item-quantity" type="number" min="1" step="1" value="${quantity}" required>
      <input aria-label="Unit price" class="item-price" type="number" min="0" step="0.01" placeholder="$0.00" value="${escapeHtml(unitPrice)}" required>
      <button type="button" class="remove-item" aria-label="Remove item">&times;</button>`;
    line.querySelectorAll('input').forEach(input => input.addEventListener('input', updateInvoicePreview));
    line.querySelector('.remove-item').addEventListener('click', () => {
      if (lineContainer.children.length > 1) line.remove();
      updateInvoicePreview();
    });
    lineContainer.appendChild(line);
    updateInvoicePreview();
  };
  addLine();
  modalRoot.querySelector('#add-item').addEventListener('click', () => addLine());
  modalRoot.querySelector('#invoice-tax').addEventListener('input', updateInvoicePreview);
  modalRoot.querySelector('#invoice-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = {
      customer_id: form.get('customer_id'),
      issue_date: form.get('issue_date'),
      due_date: form.get('due_date'),
      tax_rate: form.get('tax_rate') || '0',
      notes: form.get('notes'),
      items: [...lineContainer.querySelectorAll('.line-item')].map(line => ({
        description: line.querySelector('.item-description').value,
        quantity: line.querySelector('.item-quantity').value,
        unit_price: line.querySelector('.item-price').value
      }))
    };
    try {
      const result = await api('/api/invoices', { method: 'POST', body: JSON.stringify(payload) });
      closeModal();
      showToast(`${result.invoice_number} created`);
      renderPage();
    } catch (error) {
      const message = modalRoot.querySelector('#form-error');
      message.textContent = error.message;
      message.hidden = false;
    }
  });
}

function updateInvoicePreview() {
  const lines = [...modalRoot.querySelectorAll('.line-item')];
  const subtotal = lines.reduce((sum, line) => {
    const qty = Math.max(0, Number(line.querySelector('.item-quantity').value) || 0);
    const price = Math.max(0, Number(line.querySelector('.item-price').value) || 0);
    return sum + Math.round(qty * price * 100);
  }, 0);
  const rate = Math.min(100, Math.max(0, Number(modalRoot.querySelector('#invoice-tax').value) || 0));
  const tax = Math.round(subtotal * rate / 100);
  modalRoot.querySelector('#preview-subtotal').textContent = fmt(subtotal);
  modalRoot.querySelector('#preview-tax').textContent = fmt(tax);
  modalRoot.querySelector('#preview-total').textContent = fmt(subtotal + tax);
}

async function openInvoiceDetail(id) {
  try {
    const invoice = await api(`/api/invoices/${id}`);
    const customerAddress = [invoice.customer_address, invoice.customer_email, invoice.customer_phone].filter(Boolean).join('\n');
    showModal(invoice.invoice_number, `Issued ${dateLabel(invoice.issue_date)} · Due ${dateLabel(invoice.due_date)}`, `
      <div class="invoice-detail-top"><div><h3>${escapeHtml(invoice.invoice_number)}</h3><p>Created ${dateLabel(invoice.issue_date)}</p></div>${statusBadge(invoice)}</div>
      <div class="detail-parties"><div><label>Billed to</label><strong>${escapeHtml(invoice.customer_name)}</strong><p>${escapeHtml(customerAddress)}</p></div><div><label>Payment due</label><strong>${dateLabel(invoice.due_date)}</strong></div></div>
      <div class="table-wrap"><table class="detail-table"><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead>
      <tbody>${invoice.items.map(item => `<tr><td>${escapeHtml(item.description)}</td><td>${item.quantity}</td><td>${fmt(item.unit_price_cents)}</td><td class="amount">${fmt(item.line_total_cents)}</td></tr>`).join('')}</tbody></table></div>
      <div class="detail-summary"><div><span>Subtotal</span><span>${fmt(invoice.subtotal_cents)}</span></div><div><span>Tax (${Number(invoice.tax_rate).toFixed(2)}%)</span><span>${fmt(invoice.tax_cents)}</span></div><div class="final"><span>Total</span><span>${fmt(invoice.total_cents)}</span></div></div>
      ${invoice.notes ? `<div class="detail-notes"><strong>Notes</strong>${escapeHtml(invoice.notes)}</div>` : ''}
      <div class="modal-detail-actions"><button class="secondary-button" id="print-invoice">Print invoice</button><div>${invoice.status !== 'paid' && invoice.status !== 'void' ? '<button class="primary-button" id="mark-paid">Mark as paid</button>' : ''}${invoice.status === 'void' ? '<button class="secondary-button" id="restore-invoice">Reopen invoice</button>' : '<button class="secondary-button" id="void-invoice">Void invoice</button>'}</div></div>`, true);
    modalRoot.querySelector('#print-invoice').addEventListener('click', () => window.print());
    const changeStatus = async status => {
      try {
        await api(`/api/invoices/${invoice.id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
        closeModal();
        showToast(status === 'paid' ? 'Invoice marked as paid' : status === 'void' ? 'Invoice voided' : 'Invoice reopened');
        renderPage();
      } catch (error) { showToast(error.message); }
    };
    modalRoot.querySelector('#mark-paid')?.addEventListener('click', () => changeStatus('paid'));
    modalRoot.querySelector('#void-invoice')?.addEventListener('click', () => changeStatus('void'));
    modalRoot.querySelector('#restore-invoice')?.addEventListener('click', () => changeStatus('unpaid'));
  } catch (error) {
    showToast(error.message);
  }
}

renderPage();
