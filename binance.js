import axios from 'axios';
import crypto from 'crypto';
import { BASE_URLS, MODES } from './config.js';
import { retry } from './utils.js';
import logger from './logger.js';

function sign(queryString, secret) {
  return crypto.createHmac('sha256', secret).update(queryString).digest('hex');
}

function toQuery(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export class BinanceClient {
  constructor({ apiKey, apiSecret, mode }) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.mode = mode;
    this.isFutures = mode === MODES.FUTURES_TESTNET || mode === MODES.FUTURES_REAL;
    this.baseUrl = BASE_URLS[mode];
    this.http = axios.create({
      baseURL: this.baseUrl,
      timeout: 15000,
      headers: this.apiKey ? { 'X-MBX-APIKEY': this.apiKey } : {},
    });
  }

  async publicRequest(path, params = {}) {
    return retry(async () => {
      const res = await this.http.get(path, { params });
      return res.data;
    }, { attempts: 3, delayMs: 700 });
  }

  async signedRequest(method, path, params = {}) {
    const timestamp = Date.now();
    const fullParams = { ...params, timestamp, recvWindow: 10000 };
    const query = toQuery(fullParams);
    const signature = sign(query, this.apiSecret);
    const url = `${path}?${query}&signature=${signature}`;

    return retry(async () => {
      const res = await this.http.request({ method, url });
      return res.data;
    }, { attempts: 2, delayMs: 900 });
  }

  // ---------------- Market data ----------------

  async exchangeInfo() {
    return this.isFutures
      ? this.publicRequest('/fapi/v1/exchangeInfo')
      : this.publicRequest('/api/v3/exchangeInfo');
  }

  async tickers24hr() {
    return this.isFutures
      ? this.publicRequest('/fapi/v1/ticker/24hr')
      : this.publicRequest('/api/v3/ticker/24hr');
  }

  async klines(symbol, interval, limit = 220) {
    const path = this.isFutures ? '/fapi/v1/klines' : '/api/v3/klines';
    const raw = await this.publicRequest(path, { symbol, interval, limit });
    return raw.map((k) => ({
      openTime: k[0],
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      closeTime: k[6],
      quoteVolume: Number(k[7]),
    }));
  }

  async price(symbol) {
    const path = this.isFutures ? '/fapi/v1/ticker/price' : '/api/v3/ticker/price';
    const data = await this.publicRequest(path, { symbol });
    return Number(data.price);
  }

  // ---------------- Account ----------------

  async accountInfo() {
    const path = this.isFutures ? '/fapi/v2/account' : '/api/v3/account';
    return this.signedRequest('GET', path);
  }

  async testConnectivity() {
    await this.accountInfo();
    return true;
  }

  async availableBalance(asset = 'USDT') {
    const info = await this.accountInfo();
    if (this.isFutures) {
      const a = (info.assets || []).find((x) => x.asset === asset);
      return a ? Number(a.availableBalance) : 0;
    }
    const b = (info.balances || []).find((x) => x.asset === asset);
    return b ? Number(b.free) : 0;
  }

  async positionRisk(symbol) {
    if (!this.isFutures) return null;
    const data = await this.signedRequest('GET', '/fapi/v2/positionRisk', { symbol });
    return Array.isArray(data) ? data[0] : data;
  }

  // ---------------- Trading (Futures) ----------------

  async setLeverage(symbol, leverage) {
    if (!this.isFutures) return null;
    return this.signedRequest('POST', '/fapi/v1/leverage', { symbol, leverage });
  }

  async setMarginType(symbol, marginType = 'ISOLATED') {
    if (!this.isFutures) return null;
    try {
      return await this.signedRequest('POST', '/fapi/v1/marginType', { symbol, marginType });
    } catch (err) {
      // already set -> Binance returns error, safe to ignore
      return null;
    }
  }

  async futuresMarketOrder(symbol, side, quantity) {
    return this.signedRequest('POST', '/fapi/v1/order', {
      symbol,
      side,
      type: 'MARKET',
      quantity,
    });
  }

  async futuresStopMarket(symbol, side, stopPrice, closePosition = true, quantity) {
    const params = {
      symbol,
      side,
      type: 'STOP_MARKET',
      stopPrice,
      workingType: 'MARK_PRICE',
      priceProtect: 'TRUE',
    };
    if (closePosition) params.closePosition = 'true';
    else params.quantity = quantity;
    return this.signedRequest('POST', '/fapi/v1/order', params);
  }

  async futuresTakeProfitMarket(symbol, side, stopPrice, closePosition = true, quantity) {
    const params = {
      symbol,
      side,
      type: 'TAKE_PROFIT_MARKET',
      stopPrice,
      workingType: 'MARK_PRICE',
      priceProtect: 'TRUE',
    };
    if (closePosition) params.closePosition = 'true';
    else params.quantity = quantity;
    return this.signedRequest('POST', '/fapi/v1/order', params);
  }

  async futuresClosePosition(symbol, side, quantity) {
    return this.signedRequest('POST', '/fapi/v1/order', {
      symbol,
      side,
      type: 'MARKET',
      quantity,
      reduceOnly: 'true',
    });
  }

  async cancelOrder(symbol, orderId) {
    const path = this.isFutures ? '/fapi/v1/order' : '/api/v3/order';
    return this.signedRequest('DELETE', path, { symbol, orderId });
  }

  async openOrders(symbol) {
    const path = this.isFutures ? '/fapi/v1/openOrders' : '/api/v3/openOrders';
    return this.signedRequest('GET', path, { symbol });
  }

  // ---------------- Trading (Spot) ----------------

  async spotMarketBuy(symbol, quantity) {
    return this.signedRequest('POST', '/api/v3/order', {
      symbol,
      side: 'BUY',
      type: 'MARKET',
      quantity,
    });
  }

  async spotMarketSell(symbol, quantity) {
    return this.signedRequest('POST', '/api/v3/order', {
      symbol,
      side: 'SELL',
      type: 'MARKET',
      quantity,
    });
  }

  async spotOco(symbol, quantity, takeProfitPrice, stopPrice, stopLimitPrice) {
    return this.signedRequest('POST', '/api/v3/order/oco', {
      symbol,
      side: 'SELL',
      quantity,
      price: takeProfitPrice,
      stopPrice,
      stopLimitPrice,
      stopLimitTimeInForce: 'GTC',
    });
  }
}

export async function verifyApiKeys(apiKey, apiSecret, mode) {
  const client = new BinanceClient({ apiKey, apiSecret, mode });
  try {
    await client.testConnectivity();
    return { ok: true };
  } catch (err) {
    const msg = err?.response?.data?.msg || err.message;
    logger.warn('BINANCE', `API key verification failed for mode ${mode}: ${msg}`);
    return { ok: false, error: msg };
  }
}

export function getPublicClient(mode) {
  return new BinanceClient({ apiKey: null, apiSecret: null, mode });
}
