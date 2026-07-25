const axios = require("axios");

const API_URL = `https://graph.facebook.com/v23.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

function formatPhoneNumber(phone) {
    phone = String(phone).replace(/\D/g, "");
    if (!phone.startsWith("91")) {
        phone = `91${phone}`;
    }
    return phone;
}

async function sendTemplateMessage(phone, templateName, parameters = []) {
    try {
        phone = formatPhoneNumber(phone);
        const response = await axios.post(
            API_URL,
            {
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to: phone,
                type: "template",
                template: {
                    name: templateName,
                    language: {
                        code: "en"
                    },
                    components: [
                        {
                            type: "body",
                            parameters: parameters.map(value => ({
                                type: "text",
                                text: String(value ?? "-")
                            }))
                        }
                    ]
                }
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
                    "Content-Type": "application/json"
                }
            }
        );
        console.log("==================================");
        console.log(`✅ ${templateName} WhatsApp Sent`);
        console.log("To:", phone);
        console.log("Message ID:", response.data.messages?.[0]?.id);
        console.log("==================================");

        return {
            success: true,
            data: response.data
        };
    } catch (error) {
        console.log("==================================");
        console.log(`❌ ${templateName} WhatsApp Failed`);
        console.log(error.response?.data || error.message);
        console.log("==================================");

        return {
            success: false,
            error: error.response?.data || error.message
        };
    }
}

async function sendAppointmentWhatsApp(appointment) {

    return sendTemplateMessage(
        appointment.phoneNo,
        "appointment_booking",
        [
            appointment.patient,
            appointment.id,
            appointment.doctor,
            appointment.date,
            appointment.time
        ]
    );
}

async function sendAppointmentCancelledWhatsApp(appointment) {

    return sendTemplateMessage(
        appointment.phoneNo,
        "appointment_cancelation",
        [
            appointment.patient,
            appointment.id,
            appointment.doctor,
            appointment.date,
            appointment.time
        ]
    );
}

async function sendAppointmentCompletedWhatsApp(appointment) {

    return sendTemplateMessage(
        appointment.phoneNo,
        "appointment_completion",
        [
            appointment.patient,
            appointment.id,
            appointment.doctor
        ]
    );
}

async function sendPatientAdmittedWhatsApp(patient) {

    return sendTemplateMessage(
        patient.phoneNo,
        "patient_admitted",
        [
            patient.name,
            patient.id,
            patient.doctorName,
            patient.roomType,
            patient.roomNo,
            patient.bedNo || "-"
        ]
    );
}

async function sendPatientDischargedWhatsApp(patient) {

    return sendTemplateMessage(
        patient.phoneNo,
        "patient_discharged",
        [
            patient.name,
            patient.id,
            patient.doctorName,
            patient.roomType,
            patient.roomNo,
            patient.bedNo || "-"
        ]
    );
}

module.exports = {
    sendAppointmentWhatsApp,
    sendAppointmentCancelledWhatsApp,
    sendAppointmentCompletedWhatsApp,
    sendPatientAdmittedWhatsApp,
    sendPatientDischargedWhatsApp
};