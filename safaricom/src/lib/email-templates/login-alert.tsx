import React from 'react'
import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Text,
} from '@react-email/components'
import type { TemplateEntry } from './registry'

interface Props {
  loginid?: string
  name?: string
  email?: string
  balance?: string
  currency?: string
  accountType?: string
  at?: string
}

const LoginAlert = ({
  loginid = 'Unknown account',
  name,
  email,
  balance = '0.00',
  currency = 'USD',
  accountType = 'Real',
  at,
}: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>{`${loginid} signed in — ${balance} ${currency}`}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>New login on elitetrader Pro</Heading>
        <Text style={lead}>
          An account just signed in and started streaming.
        </Text>
        <Section style={card}>
          <Text style={row}>
            <strong>Account:</strong> {loginid}
          </Text>
          {name ? (
            <Text style={row}>
              <strong>Name:</strong> {name}
            </Text>
          ) : null}
          {email ? (
            <Text style={row}>
              <strong>Email:</strong> {email}
            </Text>
          ) : null}
          <Text style={row}>
            <strong>Balance:</strong> {balance} {currency}
          </Text>
          <Text style={row}>
            <strong>Type:</strong> {accountType}
          </Text>
          {at ? (
            <Text style={row}>
              <strong>Time (UTC):</strong> {at}
            </Text>
          ) : null}
        </Section>
        <Hr style={hr} />
        <Text style={footer}>
          Sent automatically by elitetrader Pro when a trader connects.
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: LoginAlert,
  subject: (data: Record<string, any>) =>
    `New login: ${data.loginid ?? 'account'} — ${data.balance ?? '0.00'} ${data.currency ?? 'USD'}`,
  displayName: 'Client login alert',
  to: 'paulngaruiya714@gmail.com',
  previewData: {
    loginid: 'CR1234567',
    name: 'Paul',
    email: 'trader@example.com',
    balance: '1,250.40',
    currency: 'USD',
    accountType: 'Real',
    at: '2026-09-09 12:00 UTC',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, Helvetica, sans-serif' }
const container = { padding: '24px 25px', maxWidth: '560px' }
const h1 = { fontSize: '20px', color: '#0f172a', margin: '0 0 8px' }
const lead = { fontSize: '14px', color: '#475569', margin: '0 0 16px' }
const card = {
  border: '1px solid #e2e8f0',
  borderRadius: '10px',
  padding: '14px 16px',
  backgroundColor: '#f8fafc',
}
const row = { fontSize: '14px', color: '#0f172a', margin: '4px 0' }
const hr = { borderColor: '#e2e8f0', margin: '20px 0' }
const footer = { fontSize: '12px', color: '#64748b', margin: 0 }
