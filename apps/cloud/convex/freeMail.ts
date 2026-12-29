// Mail services anyone can have an address at. Such a domain says nothing about who somebody works for, and no team can send from it.
const FREE = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|mac|aol|proton|protonmail|gmx|zoho)\.([a-z]{2,3}|com?\.[a-z]{2})$/;
export const isFreeMail = (host: string) => FREE.test(host);
