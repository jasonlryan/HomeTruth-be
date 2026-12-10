"""Generate only the visibly synthetic upload example; never imports a database."""
from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
from reportlab.lib.styles import getSampleStyleSheet
out=Path(__file__).with_name('synthetic-garage-purchase.pdf')
styles=getSampleStyleSheet()
styles['Title'].textColor=colors.HexColor('#a11919')
lines=[('Title','SYNTHETIC TEST DOCUMENT'),('Heading2','Illustrative garage purchase completion statement'),('Normal','This is fictional demonstration paperwork. It is not a real legal document.'),('Heading2','Example purchase details'),('Normal','Buyer: Maya Demo'),('Normal','Purchased component: Rear garage G1, serving the illustrative flat at 20 Alder Walk, Exampleton.'),('Normal','Title reference: TEST-GARAGE-02'),('Normal','Illustrative completion date: 2026-12-10'),('Normal','This synthetic example records a fictional completed purchase of Rear garage G1 by Maya Demo.'),('Heading2','Limits of this example'),('Normal','No real purchaser, conveyancer, registration or payment is evidenced. This statement is not a current title register and does not establish current registered ownership. Use only for testing document upload, linking and source quotations.'),('Normal','SYNTHETIC - EXAMPLE ONLY - NOT LEGAL EVIDENCE')]
story=[]
for style,text in lines:
 story.extend([Paragraph(text,styles[style]),Spacer(1,12)])
SimpleDocTemplate(str(out),pagesize=A4,rightMargin=54,leftMargin=54,topMargin=48,bottomMargin=48).build(story)
print(out)
