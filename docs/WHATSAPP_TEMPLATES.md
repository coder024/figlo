# WhatsApp message templates

Meta only lets a business start a WhatsApp conversation with a **pre-approved template**. Create each template below in
**WhatsApp Manager → Message templates → Create template**. Copy the names and texts exactly: the code sends the
variables in this order. Language: **English (en)**.

Each template has one **URL button** whose link ends in a variable. Set the button's URL to the value shown, and put
`{{1}}` at the end of it. FIGLO fills that `{{1}}` in with the order number or the tracking number (AWB).

| Name | Category | Body | Button text → URL |
|---|---|---|---|
| `figlo_order_confirmed` | Utility | Hi {{1}}, thank you for shopping with FIGLO! Your order {{2}} for {{3}} is confirmed. We'll message you here when it ships. | View order → `https://figlo.in/o/{{1}}` |
| `figlo_payment_failed` | Utility | Hi {{1}}, your payment for FIGLO order {{2}} didn't go through and you have not been charged. We're holding your items until {{3}}. | Complete payment → `https://figlo.in/o/{{1}}` |
| `figlo_order_shipped` | Utility | Hi {{1}}, your FIGLO order {{2}} has shipped with {{3}}. Tracking number: {{4}}. | Track parcel → `https://figlo.in/track/{{1}}` |
| `figlo_out_for_delivery` | Utility | Hi {{1}}, your FIGLO order {{2}} is out for delivery today. Please keep your phone handy for the delivery partner. | Track parcel → `https://figlo.in/track/{{1}}` |
| `figlo_order_delivered` | Utility | Hi {{1}}, your FIGLO order {{2}} has been delivered. We hope you love it! Need help? Just reply here. | View order → `https://figlo.in/o/{{1}}` |
| `figlo_delivery_delayed` | Utility | Hi {{1}}, your FIGLO order {{2}} is taking a little longer than we promised. We're on it with the courier and will update you soon. | View order → `https://figlo.in/o/{{1}}` |
| `figlo_order_cancelled` | Utility | Hi {{1}}, your FIGLO order {{2}} has been cancelled. {{3}} | View order → `https://figlo.in/o/{{1}}` |
| `figlo_refund_update` | Utility | Hi {{1}}, a refund of {{2}} for FIGLO order {{3}} has been {{4}}. Banks usually credit it in 5–7 working days. | View order → `https://figlo.in/o/{{1}}` |
| `figlo_return_update` | Utility | Hi {{1}}, your return {{2}} for order {{3}} is now: {{4}}. | View order → `https://figlo.in/o/{{1}}` |
| `figlo_login_otp` | **Authentication** | Meta generates the text for you: "{{1}} is your verification code." Add the security disclaimer and a 5-minute expiry. | **Copy code** button |

When Meta asks for samples, use values like `Ananya`, `FG-10001`, `₹9,600`, `Delhivery`, `1234567890123`.

## Setting up (one time)
1. Create or verify the **FIGLO business** in Meta Business Manager, then add a WhatsApp Business account.
2. Add the FIGLO phone number. It must **not** be registered on the WhatsApp app, so use a new SIM or migrate the number.
3. Create a **System User** with a permanent token that has `whatsapp_business_messaging` permission. That token is `WHATSAPP_ACCESS_TOKEN`.
4. Copy the **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID`, and copy **App → Settings → Basic → App secret** into `WHATSAPP_APP_SECRET`.
5. Set up the webhook in the app's **WhatsApp → Configuration**:
   - Callback URL: `https://figlo.in/api/hooks/whatsapp`
   - Verify token: the same value as `WHATSAPP_VERIFY_TOKEN`
   - Subscribe to the **messages** field. This gives you delivery and read receipts.

Until the templates are approved, messages fail and appear in **Admin → Messages**. Email still goes out, and you can
re-send any message once its template is approved.
