const sessionKey = 'dalalek_stocktake_session';

export function getStocktakeToken() {
  return sessionStorage.getItem(sessionKey);
}

export function setStocktakeToken(token: string) {
  sessionStorage.setItem(sessionKey, token);
}

export function clearStocktakeToken() {
  sessionStorage.removeItem(sessionKey);
}
