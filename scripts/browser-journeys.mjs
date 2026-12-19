import { expect } from '@playwright/test';

export async function signInOwner(page, origin, password) {
  await page.goto(origin);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your forms' })).toBeVisible();
}

export async function openEmbedDialog(page) {
  const button = page.getByRole('button', { name: 'Embed on website' });
  await button.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Embed on your website' });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function applyResponseFilters(page, { search, from, to }) {
  await page.getByRole('searchbox', { name: 'Search answers' }).fill(search);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByLabel('From date (UTC)').fill(from);
  await page.getByLabel('To date (UTC)').fill(to);
  await page.getByRole('button', { name: 'Apply', exact: true }).press('Enter');
}

export async function openEmailAlerts(page) {
  await page.getByRole('button', { name: 'Email alerts' }).click();
  const dialog = page.getByRole('dialog', { name: 'Email alerts' });
  await expect(dialog).toBeVisible();
  return dialog;
}
